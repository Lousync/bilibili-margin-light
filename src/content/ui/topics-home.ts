import type { Video } from '../api/feed';
import {
  topicFeed, type TopicFeedResult, type TopicSection, type TopicSourceSection, type TopicVideo,
} from '../api/topics';
import type { Settings } from '../../shared/settings';
import type { FilterRuntime } from '../filter-runtime';
import { targetOfVideo } from '../filter-targets';
import { fmtDuration, h } from '../dom';
import { openBili } from '../navigation';
import { videoCard } from './card';
import type { ContextMenu } from './context-menu';
import { attachPreview } from './preview';
import { bindCardMenu } from './card-menu';

export interface TopicsHomeOptions {
  /** 卡片菜单里的 toast 挂载点（一般是首页 app 根节点） */
  root: () => HTMLElement;
  onLater: () => void;
  onBlock: (v: Video) => void;
  /** 打开设置里的「首页 → 主题分组」 */
  onSettings: () => void;
}

export interface TopicsHome {
  el: HTMLElement;
  /** 拉取主题来源和观看进度；force 会绕过数据层缓存 */
  load(force?: boolean): Promise<void>;
  update(s: Settings): void;
  destroy(): void;
}

function topicsKey(s: Settings): string {
  return JSON.stringify([s.homeTopics, s.homeGroupSize]);
}

const sourceMeta = (source: TopicSourceSection): string =>
  source.kind === 'video'
    ? '单集视频'
    : `${source.kind === 'season' ? '合集' : '系列'} · ${source.total || '?'} 集`;

const continueText: Record<TopicSection['continueState'], string> = {
  start: '开始学习',
  continue: '继续学习',
  restart: '重新学习',
  open: '打开来源',
};

/**
 * 首页「主题」标签：每个主题由多个合集/系列/单集组成，
 * 按来源顺序展示卡片，并根据观看历史标记已看和提供继续学习入口。
 */
export function createTopicsHome(
  host: HTMLElement,
  getSettings: () => Settings,
  filter: FilterRuntime,
  cm: ContextMenu,
  opts: TopicsHomeOptions,
): TopicsHome {
  let settings = getSettings();
  let result: TopicFeedResult | null = null;
  let failure = '';
  let loading = false;
  /** 加载中再次触发时合并成一次后续请求；true 表示下一次要绕缓存 */
  let queued: boolean | null = null;
  let destroyed = false;
  let gen = 0;
  let controller: AbortController | null = null;
  const expanded = new Set<string>();

  host.classList.add('group-feed', 'topics-feed');
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', '首页主题');
  const stopPreview = attachPreview(host, () => getSettings().hoverPreview);
  bindCardMenu(host, cm, opts.root, { onBlock: opts.onBlock, onLater: opts.onLater });
  const offFilter = filter.onChange(() => {
    if (!destroyed && !host.hidden) render();
  });

  const manageBtn = () => h('button', {
    type: 'button', class: 'ghost small group-manage', onclick: opts.onSettings,
  }, '管理主题');

  const refreshBtn = () => h('button', {
    type: 'button', class: 'ghost small', title: '重新读取来源和已看进度',
    onclick: () => void load(true),
  }, '刷新进度');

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

  function progressBadge(item: TopicVideo): HTMLElement | null {
    if (item.state === 'none') return null;
    const label = item.state === 'watched' ? '已看' : `看到 ${fmtDuration(Math.max(1, item.progress))}`;
    return h('span', {
      class: `topic-watch topic-watch-${item.state}`,
      title: item.state === 'watched' ? '已看完' : `上次看到 ${fmtDuration(Math.max(1, item.progress))}`,
    }, label);
  }

  function cardNode(item: TopicVideo, index: number, hide: Set<string>): HTMLElement {
    const card = videoCard(item.video, index, { more: true, hide, inlineTime: true });
    const badge = progressBadge(item);
    if (badge) card.querySelector('.cover')?.append(badge);
    return card;
  }

  function sourceCover(source: TopicSourceSection): HTMLElement | null {
    if (!source.cover) return null;
    const fallback = () => h('span', {
      class: 'topic-source-cover topic-source-cover-empty', 'aria-hidden': 'true',
    }, (source.name || '主').slice(0, 1));
    const img = h('img', {
      class: 'topic-source-cover', src: source.cover, alt: '', loading: 'lazy', decoding: 'async',
    });
    img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
    return img;
  }

  function sourceNode(section: TopicSection, source: TopicSourceSection): HTMLElement {
    const titleId = `topic-src-${section.id}-${source.id}`;
    const gridId = `${titleId}-grid`;
    const visible = source.videos.filter((item) => filter.allows(targetOfVideo(item.video)));
    const head = h('header', { class: 'topic-source-head' },
      sourceCover(source),
      h('h3', { class: 'topic-source-name', id: titleId, title: source.name }, source.name),
      h('span', { class: 'topic-source-meta' }, sourceMeta(source)),
      source.watched ? h('span', { class: 'topic-source-watched' }, `已看 ${source.watched} / ${source.videos.length}`) : null,
      h('a', {
        class: 'ghost small topic-source-open', href: source.url, target: '_blank', rel: 'noopener',
      }, '打开来源'),
    );
    const sec = h('div', { class: 'topic-source', 'aria-labelledby': titleId });
    if (!source.videos.length && source.error) {
      sec.append(head, note(`来源加载失败：${source.error}`, retryBtn()));
    } else if (!visible.length) {
      sec.append(head, h('div', { class: 'group-empty' },
        h('p', {}, source.videos.length ? '这个来源暂时没有符合过滤条件的视频。' : '这个来源暂时没有视频。')));
    } else {
      const key = `${section.id}:${source.id}`;
      let open = expanded.has(key);
      const grid = h('div', { class: 'grid home-grid group-grid topic-grid', id: gridId });
      const toggle = visible.length > settings.homeGroupSize ? h('button', {
        type: 'button', class: 'ghost small group-toggle', 'aria-controls': gridId,
        onclick: () => {
          open = !open;
          if (open) expanded.add(key);
          else expanded.delete(key);
          paint();
        },
      }, '展开') as HTMLButtonElement : null;
      if (toggle) head.append(toggle);
      const paint = () => {
        const limit = open ? visible.length : Math.min(settings.homeGroupSize, visible.length);
        const hide = new Set<string>(settings.homeHide);
        grid.replaceChildren(...visible.slice(0, limit).map((item, index) => cardNode(item, index, hide)));
        if (toggle) {
          toggle.textContent = open ? '收起' : '展开';
          toggle.setAttribute('aria-expanded', String(open));
          toggle.setAttribute('aria-label', `${open ? '收起' : '展开'}「${source.name}」`);
        }
      };
      paint();
      sec.append(head, grid);
      if (source.error) sec.append(note(`部分集数没有取到：${source.error}`, retryBtn()));
      if (source.total > source.videos.length) {
        sec.append(note(`这个来源共 ${source.total} 集，当前加载了前 ${source.videos.length} 集。`));
      }
    }
    return sec;
  }

  function sectionNode(section: TopicSection, index: number): HTMLElement {
    const titleId = `topic-title-${index}`;
    const progress = section.watched
      ? h('span', { class: 'topic-total-progress' }, `已看 ${section.watched} / ${section.total}`)
      : null;
    const continueTitle = [section.continueLabel, section.continueTitle].filter(Boolean).join(' · ');
    const cont = h('button', {
      type: 'button', class: 'ghost small topic-continue',
      title: continueTitle ? `${continueText[section.continueState]}：${continueTitle}` : undefined,
      'aria-label': continueTitle ? `${continueText[section.continueState]}：${continueTitle}` : undefined,
      disabled: !section.continueUrl,
      onclick: () => { if (section.continueUrl) openBili(section.continueUrl); },
    }, continueText[section.continueState]);
    const head = h('header', { class: 'group-head topic-head' },
      h('h2', { class: 'group-name', id: titleId }, section.name),
      h('span', { class: 'group-count' }, `${section.sources.length} 个来源 · ${section.total} 个视频`),
      progress,
      cont,
    );
    const sec = h('section', { class: 'group-sec topic-sec', 'aria-labelledby': titleId });
    sec.append(head);
    for (const source of section.sources) sec.append(sourceNode(section, source));
    return sec;
  }

  function render(): void {
    if (destroyed) return;
    stopPreview();
    const nodes: Node[] = [
      h('div', { class: 'group-feed-bar' },
        h('span', { class: 'group-feed-label' }, '主题'),
        h('div', { class: 'group-feed-actions' }, refreshBtn(), manageBtn()),
      ),
    ];

    if (!result) {
      nodes.push(failure ? state(`主题加载失败：${failure}`, [retryBtn()]) : note('正在加载主题…'));
    } else if (!settings.homeTopics.length) {
      nodes.push(state('把课程合集、系列或单个视频整理成主题，首页会按主题分组显示。', [manageBtn()]));
    } else if (!result.sections.length) {
      nodes.push(state('主题里还没有可显示的来源，去设置里添加合集或视频。', [manageBtn()]));
    } else {
      if (result.partial) nodes.push(note('部分来源暂时没有取到，内容可能不完整。', retryBtn()));
      if (failure) nodes.push(note(`刷新失败：${failure}`, retryBtn()));
      if (!result.history) nodes.push(note('登录 B 站后可显示已看进度和继续学习位置。'));
      result.sections.forEach((section, index) => nodes.push(sectionNode(section, index)));
    }
    host.replaceChildren(...nodes);
  }

  async function load(force = false): Promise<void> {
    if (destroyed) return;
    if (loading) {
      queued = queued === true || force;
      return;
    }
    settings = getSettings();
    if (!settings.homeTopics.length) {
      result = { sections: [], history: false, partial: false };
      failure = '';
      render();
      return;
    }
    loading = true;
    failure = '';
    const token = ++gen;
    const ac = new AbortController();
    controller?.abort();
    controller = ac;
    if (!result) render();
    host.setAttribute('aria-busy', 'true');
    try {
      const next = await topicFeed(settings.homeTopics, { signal: ac.signal, refresh: force });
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
    const dataChanged = topicsKey(prev) !== topicsKey(next);
    const viewChanged = prev.homeHide.join() !== next.homeHide.join() || prev.hoverPreview !== next.hoverPreview;
    if (dataChanged) {
      // 主题/显示数量变了，旧结果不再对应；取消在途请求，等 app 重新 load()。
      gen++;
      controller?.abort();
      controller = null;
      loading = false;
      queued = null;
      result = null;
      failure = '';
      expanded.clear();
      host.removeAttribute('aria-busy');
      render();
    } else if (viewChanged && !host.hidden) {
      render();
    }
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
