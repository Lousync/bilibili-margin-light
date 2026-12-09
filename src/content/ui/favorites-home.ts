import type { Video } from '../api/feed';
import { homeFavorites, type HomeFavResult, type HomeFavSection } from '../api/home-favorites';
import type { Settings } from '../../shared/settings';
import type { FilterRuntime } from '../filter-runtime';
import { targetOfVideo } from '../filter-targets';
import { h } from '../dom';
import { videoCard } from './card';
import type { ContextMenu } from './context-menu';
import { attachPreview } from './preview';
import { bindCardMenu } from './card-menu';

export interface FavoritesHomeOptions {
  /** 卡片菜单里的 toast 挂载点（一般是首页 app 根节点） */
  root: () => HTMLElement;
  onLater: () => void;
  onBlock: (v: Video) => void;
  /** 打开设置里的「首页收藏夹」锚点 */
  onSettings: () => void;
}

export interface FavoritesHome {
  el: HTMLElement;
  /** 拉取/刷新选中的收藏夹；force 会绕过数据层缓存 */
  load(force?: boolean): Promise<void>;
  update(s: Settings): void;
  destroy(): void;
}

function selectionKey(s: Settings): string {
  return s.homeFavFolders.join('|');
}

/** 小尺寸封面走 B 站图片处理，避免为一行标题拉大图。 */
function coverThumb(url: string): string {
  return url ? `${url}@96w_96h_1c.webp` : '';
}

/**
 * 首页「收藏夹」标签：每个选中的收藏夹一条标题 + 一行卡片，默认显示
 * homeGroupSize 张，展开后显示数据层返回的全部。只读，不修改 B 站收藏夹。
 */
export function createFavoritesHome(
  host: HTMLElement,
  getSettings: () => Settings,
  filter: FilterRuntime,
  cm: ContextMenu,
  opts: FavoritesHomeOptions,
): FavoritesHome {
  let settings = getSettings();
  let result: HomeFavResult | null = null;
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
  host.setAttribute('aria-label', '首页收藏夹');
  const stopPreview = attachPreview(host, () => getSettings().hoverPreview);
  bindCardMenu(host, cm, opts.root, { onBlock: opts.onBlock, onLater: opts.onLater });
  const offFilter = filter.onChange(() => {
    if (!destroyed && !host.hidden) render();
  });

  const manageBtn = () => h('button', {
    type: 'button', class: 'ghost small group-manage', onclick: opts.onSettings,
  }, '管理收藏夹');

  const retryBtn = () => h('button', {
    type: 'button', class: 'ghost small', onclick: () => void load(true),
  }, '重试');

  const state = (text: string, actions: Node[] = []) => h('div', { class: 'group-empty', role: 'status' },
    h('p', {}, text),
    actions.length ? h('div', { class: 'group-empty-actions' }, ...actions) : null,
  );

  const note = (text: string, action?: Node) => h('div', { class: 'group-note', role: 'status' },
    h('span', {}, text), action ?? null,
  );

  const loginLink = () => h('a', {
    class: 'ghost small', href: 'https://passport.bilibili.com/login', target: '_blank',
  }, '去登录');

  function render(): void {
    if (destroyed) return;
    stopPreview();
    const nodes: Node[] = [
      h('div', { class: 'group-feed-bar' },
        h('span', { class: 'group-feed-label' }, '收藏夹'),
        manageBtn(),
      ),
    ];

    if (!result) {
      nodes.push(failure ? state(`收藏夹加载失败：${failure}`, [retryBtn()]) : note('正在加载收藏夹…'));
    } else if (!result.login) {
      nodes.push(state('登录 B 站后才能读取收藏夹。', [loginLink()]));
    } else if (!settings.homeFavFolders.length) {
      nodes.push(result.totalFolders
        ? state(`你共有 ${result.totalFolders} 个收藏夹，去设置里选择要显示哪些。`, [manageBtn()])
        : state('还没有创建收藏夹，先去 B 站收藏几个视频吧。'));
    } else if (!result.sections.length) {
      nodes.push(state('选择的收藏夹不存在或已删除，请重新选择要显示的收藏夹。',
        result.partial ? [retryBtn(), manageBtn()] : [manageBtn()]));
    } else {
      if (result.partial) nodes.push(note('部分收藏夹内容暂时没有取到，内容可能不完整。', retryBtn()));
      if (failure) nodes.push(note(`刷新失败：${failure}`, retryBtn()));
      const shown = new Set(result.sections.map((section) => section.id));
      const missing = settings.homeFavFolders.filter((id) => !shown.has(String(id)));
      if (missing.length) nodes.push(note(`有 ${missing.length} 个选择的收藏夹不存在或已删除，请重新选择。`, manageBtn()));
      result.sections.forEach((section, i) => nodes.push(sectionNode(section, i)));
    }
    host.replaceChildren(...nodes);
  }

  function sectionNode(section: HomeFavSection, index: number): HTMLElement {
    const titleId = `fav-title-${index}`;
    const gridId = `fav-grid-${index}`;
    const visible = section.videos.filter((v) => filter.allows(targetOfVideo(v)));
    const head = h('header', { class: 'group-head fav-head' },
      section.cover ? h('img', {
        class: 'fav-sec-cover', src: coverThumb(section.cover), alt: '',
        loading: 'lazy', decoding: 'async',
      }) : null,
      h('h2', { class: 'group-name', id: titleId, title: section.name }, section.name),
      h('span', { class: 'group-count', title: `${section.count} 个收藏` }, `${section.count} 个收藏`),
      section.private ? h('span', { class: 'fav-private', title: '私密收藏夹' }, '私密') : null,
    );
    const sec = h('section', { class: 'group-sec', 'aria-labelledby': titleId });

    if (!visible.length) {
      sec.append(head, h('div', { class: 'group-empty' },
        h('p', {}, section.videos.length
          ? '这个收藏夹暂时没有符合过滤条件的视频。'
          : section.count
            ? '这个收藏夹里没有可展示的普通视频，可能包含番剧、课程等非视频内容。'
            : '这个收藏夹还没有视频。')));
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
    controller?.abort();
    controller = ac;
    if (!result) render();
    host.setAttribute('aria-busy', 'true');
    try {
      const next = await homeFavorites(settings.homeFavFolders, {
        size: settings.homeGroupSize,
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
    const selectionChanged = selectionKey(prev) !== selectionKey(next);
    const viewChanged = prev.homeGroupSize !== next.homeGroupSize
      || prev.homeHide.join() !== next.homeHide.join()
      || prev.hoverPreview !== next.hoverPreview;
    if (selectionChanged) {
      // 选择变了，旧结果不再对应当前设置：取消在途请求，等 app 重新 load()。
      gen++;
      controller?.abort();
      controller = null;
      loading = false;
      queued = null;
      result = null;
      failure = '';
      expanded.clear();
      host.removeAttribute('aria-busy');
    }
    if (selectionChanged || viewChanged) render();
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
