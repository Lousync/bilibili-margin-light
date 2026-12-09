import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Close = ReturnType<typeof vi.fn>;

interface BootOptions {
  off?: 'query' | 'storage';
  player?: { close: Close; isOpen?: () => boolean } | null;
  input?: { checked: boolean; click: () => void } | null;
  readyState?: string;
}

function boot(options: BootOptions = {}) {
  const add = vi.fn();
  const remove = vi.fn();
  const listeners = new Map<string, (event: unknown) => void>();
  const state = {
    pathname: '/video/BV1',
    search: options.off === 'query' ? '?margin=off' : '?p=1',
    player: options.player === null ? null : (options.player ?? { close: vi.fn(), isOpen: () => false }),
    input: options.input ?? null,
    pill: null as object | null,
  };
  let tick: (() => void) | null = null;

  vi.stubGlobal('window', {
    get player() { return state.player ? { danmaku: state.player } : undefined; },
    setInterval: (fn: () => void) => { tick = fn; return 1; },
    clearInterval: vi.fn(),
  });
  vi.stubGlobal('document', {
    readyState: options.readyState ?? 'complete',
    documentElement: { classList: { add, remove } },
    querySelector: (selector: string) =>
      selector === '.bui-danmaku-switch-input' ? state.input : null,
    getElementById: (id: string) => (id === 'margin-back' ? state.pill : null),
    addEventListener: (type: string, fn: (event: unknown) => void) => { listeners.set(type, fn); },
  });
  vi.stubGlobal('location', {
    get pathname() { return state.pathname; },
    get search() { return state.search; },
  });
  vi.stubGlobal('sessionStorage', {
    getItem: () => (options.off === 'storage' ? '1' : null),
  });
  class FakeVideo {
    closest = () => ({});
  }
  vi.stubGlobal('HTMLVideoElement', FakeVideo);

  return {
    add,
    remove,
    state,
    tick: () => tick?.(),
    metadata: () => listeners.get('loadedmetadata')?.({ target: new FakeVideo() }),
  };
}

const load = () => import('../../src/content/danmaku-default');

describe('播放页默认关闭弹幕', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('每个新视频只关一次，同一视频内手动重开不会再关', async () => {
    const env = boot();
    await load();

    expect(env.add).toHaveBeenCalledWith('margin-dm-boot');
    env.tick();
    env.tick();
    env.tick();
    expect(env.state.player?.close).toHaveBeenCalledTimes(1);
    expect(env.remove).toHaveBeenCalledWith('margin-dm-boot');

    env.state.pathname = '/video/BV2';
    env.tick();
    env.tick();
    expect(env.state.player?.close).toHaveBeenCalledTimes(2);
  });

  it('loadedmetadata 也能触发新视频的关闭', async () => {
    const env = boot();
    await load();
    env.tick();
    expect(env.state.player?.close).toHaveBeenCalledTimes(1);

    env.state.pathname = '/video/BV2';
    env.metadata();
    expect(env.state.player?.close).toHaveBeenCalledTimes(2);
    env.metadata();
    expect(env.state.player?.close).toHaveBeenCalledTimes(2);
  });

  it.each(['query', 'storage'] as const)('尊重 margin=off（%s）', async kind => {
    const env = boot({ off: kind });
    await load();
    expect(env.add).not.toHaveBeenCalled();
    expect(env.state.player?.close).not.toHaveBeenCalled();
    env.tick();
    expect(env.state.player?.close).not.toHaveBeenCalled();
  });

  it('回到原版（出现 #margin-back）时不关弹幕', async () => {
    const env = boot();
    env.state.pill = {};
    await load();
    env.tick();
    expect(env.state.player?.close).not.toHaveBeenCalled();
    expect(env.remove).toHaveBeenCalledWith('margin-dm-boot');
  });

  it('API 不可用时原生开关只点一次', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const click = vi.fn();
    const env = boot({ player: null, input: { checked: true, click } });
    await load();

    env.tick();
    expect(click).not.toHaveBeenCalled();
    now.mockReturnValue(2_100);
    env.tick();
    expect(click).toHaveBeenCalledTimes(1);
    now.mockReturnValue(3_000);
    env.tick();
    expect(click).toHaveBeenCalledTimes(1);
    expect(env.remove).toHaveBeenCalledWith('margin-dm-boot');
  });

  it('30 秒等不到播放器就撤掉启动遮罩', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    const env = boot({ player: null });
    await load();

    env.tick();
    expect(env.remove).not.toHaveBeenCalled();
    now.mockReturnValue(30_001);
    env.tick();
    expect(env.remove).toHaveBeenCalledWith('margin-dm-boot');
  });

  it('页面一直 loading 时也会在 30 秒后撤掉启动遮罩', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    const env = boot({ player: null, readyState: 'loading' });
    await load();

    env.tick();
    expect(env.remove).not.toHaveBeenCalled();
    now.mockReturnValue(30_001);
    env.tick();
    expect(env.remove).toHaveBeenCalledWith('margin-dm-boot');
  });
});
