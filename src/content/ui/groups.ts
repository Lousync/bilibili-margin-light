import type { Video } from '../api/feed';
import { groupFeed, type GroupFeedResult, type GroupSection } from '../api/follow-groups';
import type { Settings } from '../../shared/settings';
import type { FilterRuntime } from '../filter-runtime';
import { targetOfVideo } from '../filter-targets';
import { h } from '../dom';
import { videoCard } from './card';
import type { ContextMenu } from './context-menu';
import { attachPreview } from './preview';
import { bindCardMenu } from './card-menu';

export interface GroupFeedOptions {
  /** 卡片菜单里的 toast 挂载点（一般是首页 app 根节点） */
  root: () => HTMLElement;
  onLater: () => void;
  onBlock: (v: Video) => void;
  onSettings: () => void;
}

export interface GroupFeed {
  el: HTMLElement;
  /** 拉取/刷新分组内容；force 会绕过数据层缓存 */
  load(force?: boolean): Promise<void>;
  update(s: Settings): void;
  destroy(): void;
}

/** 只比较会影响分组数据和卡片的字段；homeHide 变化不需要重新请求 */
function dataKey(s: Settings): string {
  return JSON.stringify([s.homeGroups, s.homeGroupSize, s.homeGroupUngrouped]);
}

/**
 * 首页关注分组：每个分组一条标题 + 一行卡片，默认显示 homeGroupSize 张，
 * 展开后显示数据层返回的全部（最多约 size × 3）。只读，不修改 B 站数据。
 */
export function createGroupFeed(
  host: HTMLElement,
  getSettings: () => Settings,
  filter: FilterRuntime,
  cm: ContextMenu,
  opts: GroupFeedOptions,
): GroupFeed {
  let settings = getSettings();
  let result: GroupFeedResult | null = null;
  let failure = '';
  let loading = false;
  /** 加载中再次触发时合并成一次后续请求；true 表示下一次要绕缓存 */
  let queued: boolean | null = null;
  let destroyed = false;
  let gen = 0;
  let controller: AbortController | null = null;
  const expanded = new Set<string>();

  host.classList.add('group-feed');
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', '关注分组');
  const stopPreview = attachPreview(host, () => getSettings().hoverPreview);
  bindCardMenu(host, cm, opts.root, { onBlock: opts.onBlock, onLater: opts.onLater });
  const offFilter = filter.onChange(() => {
    if (!destroyed && !host.hidden) render();
  });

  const manageBtn = () => h('button', {
    type: 'button', class: 'ghost small group-manage', onclick: opts.onSettings,
  }, '管理分组');

  const retryBtn = () => h('button', {
    type: 'button', class: 'ghost small', onclick: () => void load(true),
  }, '重试');

  const state = (text: string, actions: Node[] = []) => h('div', { class: 'group-empty', role: 'status' },
    h('p', {}, text),
    actions.length ? h('div', { class: 'group-empty-actions' }, ...actions) : null,
  );

  const note = (text: string, action?: Node) => h('div', { class: 'group-note', role: 'status' },
    h('span', {}, text), action ?? null);

  function render(): void {
    if (destroyed) return;
    stopPreview();
    const nodes: Node[] = [
      h('div', { class: 'group-feed-bar' },
        h('span', { class: 'group-feed-label' }, '关注分组'),
        manageBtn(),
      ),
    ];

    if (!result) {
      nodes.push(failure ? state(`分组加载失败：${failure}`, [retryBtn()]) : note('正在加载关注分组…'));
    } else if (!result.login) {
      nodes.push(state('登录 B 站后才能读取关注分组。', [
        h('a', { class: 'ghost small', href: 'https://passport.bilibili.com/login', target: '_blank' }, '去登录'),
      ]));
    } else if (!result.sections.length) {
      nodes.push(state(result.totalFollowings ? '目前没有可显示的关注分组。' : '还没有关注任何 UP。'));
    } else {
      if (result.partial) nodes.push(note('部分 UP 的投稿暂时没有取到，内容可能不完整。', retryBtn()));
      if (failure) nodes.push(note(`刷新失败：${failure}`, retryBtn()));
      result.sections.forEach((section, i) => nodes.push(sectionNode(section, i)));
    }
    host.replaceChildren(...nodes);
  }

  function sectionNode(section: GroupSection, index: number): HTMLElement {
    const titleId = `group-title-${index}`;
    const gridId = `group-grid-${index}`;
    const visible = section.videos.filter((v) => filter.allows(targetOfVideo(v)));
    const head = h('header', { class: 'group-head' },
      h('h2', { class: 'group-name', id: titleId, title: section.name }, section.name),
      h('span', { class: 'group-count', title: `${section.count} 位 UP 主` }, `${section.count} 位 UP`),
    );
    const sec = h('section', { class: 'group-sec', 'aria-labelledby': titleId });

    if (!visible.length) {
      sec.append(head, h('div', { class: 'group-empty' },
        h('p', {}, section.videos.length ? '这个分组暂时没有符合过滤条件的视频。' : '这个分组暂时没有新视频。')));
      return sec;
    }

    let open = expanded.has(section.id);
    const grid = h('div', { class: 'grid home-grid group-grid', id: gridId });
    const toggle = visible.length > settings.homeGroupSize ? h('button', {
      type: 'button', class: 'ghost small group-toggle', 'aria-controls': gridId,
      onclick: () => {
        open = !open;
        if (open) expanded.add(section.id);
        else expanded.delete(section.id);
        paint();
      },
    }, '展开') as HTMLButtonElement : null;
    if (toggle) head.append(toggle);

    const paint = () => {
      const limit = open ? visible.length : Math.min(settings.homeGroupSize, visible.length);
      const hide = new Set<string>(settings.homeHide);
      grid.replaceChildren(...visible.slice(0, limit).map((v, i) => videoCard(v, i, { more: true, hide, inlineTime: true })));
      if (toggle) {
        toggle.textContent = open ? '收起' : '展开';
        toggle.setAttribute('aria-expanded', String(open));
        toggle.setAttribute('aria-label', `${open ? '收起' : '展开'}「${section.name}」`);
      }
    };

    paint();
    sec.append(head, grid);
    return sec;
  }

  async function load(force = false): Promise<void> {
    if (destroyed) return;
    if (loading) {
      queued = queued === true || force;
      return;
    }
    loading = true;
    settings = getSettings();
    failure = '';
    const token = ++gen;
    const ac = new AbortController();
    controller = ac;
    if (!result) render();
    host.setAttribute('aria-busy', 'true');
    try {
      const next = await groupFeed(settings.homeGroups, {
        size: settings.homeGroupSize,
        includeUngrouped: settings.homeGroupUngrouped,
        signal: ac.signal,
        refresh: force,
      });
      if (destroyed || token !== gen) return;
      result = next;
      failure = '';
      render();
    } catch (err) {
      if (destroyed || token !== gen || ac.signal.aborted) return;
      failure = (err as Error)?.message || '请稍后再试';
      render();
    } finally {
      if (token === gen) {
        loading = false;
        host.removeAttribute('aria-busy');
        if (controller === ac) controller = null;
        const again = queued;
        queued = null;
        if (again !== null && !destroyed) void load(again);
      }
    }
  }

  function update(next: Settings): void {
    if (destroyed) return;
    const prev = settings;
    settings = next;
    const dataChanged = dataKey(prev) !== dataKey(next);
    const viewChanged = prev.homeHide.join() !== next.homeHide.join() || prev.hoverPreview !== next.hoverPreview;
    // 数据变化由 app 在「分组」标签下调用 load() 重新聚合；这里只更新设置引用。
    if (!dataChanged && viewChanged && !host.hidden) render();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    gen++;
    queued = null;
    controller?.abort();
    controller = null;
    offFilter();
    stopPreview();
    host.removeAttribute('aria-busy');
    host.replaceChildren();
  }

  return { el: host, load, update, destroy };
}
