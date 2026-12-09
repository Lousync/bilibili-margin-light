import type { Video } from '../api/feed';
import { AiLoginError, collectAiContext, type AiContext } from '../api/ai-context';
import {
  createAiPlaylist, deleteAiPlaylist, loadAiPlaylists, removeAiPlaylistItem, renameAiPlaylist,
  type AiPlaylist, type AiPlaylistItem,
} from '../api/ai-playlists';
import {
  AI_PROVIDER_LABELS, parseAiPlan,
  type AiCandidate, type AiPlan, type AiPlaylistSuggestion,
} from '../../shared/ai';
import type { Settings } from '../../shared/settings';
import type { FilterRuntime } from '../filter-runtime';
import { targetOfVideo } from '../filter-targets';
import { fmtDuration, h, icon, ICONS } from '../dom';
import { openBili } from '../navigation';
import { toast } from './controls';
import { videoCard } from './card';
import type { ContextMenu } from './context-menu';
import { attachPreview } from './preview';
import { bindCardMenu } from './card-menu';

export interface AiHomeOptions {
  /** 卡片菜单里的 toast 挂载点（一般是首页 app 根节点） */
  root: () => HTMLElement;
  onLater: () => void;
  onBlock: (v: Video) => void;
  /** 打开设置里的「首页 → AI 推荐」 */
  onSettings: () => void;
}

export interface AiHome {
  el: HTMLElement;
  /** 切到 AI 标签时调用：检查 key、刷新本地播放列表，不会自动请求模型 */
  activate(): void;
  update(s: Settings): void;
  destroy(): void;
}

interface AiKeyReply {
  ok?: boolean;
  hasKey?: boolean;
  invalidKey?: boolean;
  error?: string;
}

interface AiGenerateReply {
  ok?: boolean;
  content?: string;
  error?: string;
}

const request = async <T>(message: Record<string, unknown>): Promise<T | null> => {
  try {
    return await chrome.runtime.sendMessage(message) as T;
  } catch {
    return null;
  }
};

const sourceEnabled = (s: Settings): boolean =>
  s.aiUseHistory || s.aiUseFavorites || s.aiUseFollowing;

const sourceText = (s: Settings): string => {
  const parts = [
    s.aiUseHistory ? '观看历史' : '',
    s.aiUseFavorites ? '收藏夹' : '',
    s.aiUseFollowing ? '关注动态' : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' / ') : '未选择数据来源';
};

const aiConfigKey = (s: Settings): string =>
  JSON.stringify([s.aiProvider, s.aiModel, s.aiUseHistory, s.aiUseFavorites, s.aiUseFollowing, s.aiConsent]);

function candidateVideo(candidate: AiCandidate, reason: string): Video {
  return {
    bvid: candidate.bvid,
    cid: 0,
    title: candidate.title,
    cover: candidate.cover,
    duration: candidate.duration,
    author: candidate.author,
    mid: candidate.mid,
    face: '',
    views: candidate.views ?? NaN,
    danmaku: NaN,
    pubdate: 0,
    reason: reason || undefined,
  };
}

function playlistItem(candidate: AiCandidate, reason: string): AiPlaylistItem {
  return {
    bvid: candidate.bvid,
    title: candidate.title,
    author: candidate.author,
    mid: candidate.mid,
    cover: candidate.cover,
    duration: candidate.duration,
    reason: reason || undefined,
  };
}

/**
 * 首页「AI」标签：把观看历史 / 收藏 / 关注动态的摘要交给用户自己配置的
 * OpenCode 模型，生成今日推荐和本地播放列表。只读 B 站数据，不写收藏夹。
 */
export function createAiHome(
  host: HTMLElement,
  getSettings: () => Settings,
  filter: FilterRuntime,
  cm: ContextMenu,
  opts: AiHomeOptions,
): AiHome {
  let settings = getSettings();
  let result: AiPlan | null = null;
  let context: AiContext | null = null;
  let failure = '';
  let loading = false;
  let progress = '';
  let generation = 0;
  let controller: AbortController | null = null;
  let destroyed = false;

  let hasKey: boolean | null = null;
  let keyChecking = false;
  let keyFailure = '';
  let keyGen = 0;

  let playlists: AiPlaylist[] | null = null;
  let playlistsLoading = false;
  let playlistsFailure = '';
  let playlistsGen = 0;
  let listBusy = false;

  const listeners = new AbortController();
  let sheetRoot: HTMLElement | null = null;

  host.classList.add('group-feed', 'ai-home');
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', 'AI 推荐');
  const stopPreview = attachPreview(host, () => getSettings().hoverPreview);
  bindCardMenu(host, cm, opts.root, { onBlock: opts.onBlock, onLater: opts.onLater });
  const offFilter = filter.onChange(() => {
    if (!destroyed && !host.hidden) renderResult();
  });

  const actionButton = (label: string): HTMLButtonElement => h('button', {
    type: 'button', class: 'ghost small', onclick: opts.onSettings,
  }, label);
  const recheckButton = (): HTMLButtonElement => h('button', {
    type: 'button', class: 'ghost small', onclick: () => void refreshKeyStatus(),
  }, '重新检查');

  const head = h('header', { class: 'ai-head' },
    h('div', { class: 'ai-head-main' },
      h('div', { class: 'eyebrow ai-eyebrow' }, h('span', { class: 'en' }, 'AI CURATION')),
      h('h2', { class: 'ai-title' }, 'AI 推荐'),
      h('p', { class: 'ai-desc' },
        '用你自己的 OpenCode API key，把最近的观看、收藏和关注整理成今日推荐与本地播放列表。'),
    ),
    h('div', { class: 'ai-head-actions' }, actionButton('AI 设置')),
  );

  const configEl = h('div', { class: 'ai-config', 'aria-live': 'polite' });
  const prompt = h('input', {
    type: 'text', class: 'ai-prompt', placeholder: '今天想看什么？', 'aria-label': '今天想看什么？',
    maxlength: '300', autocomplete: 'off', spellcheck: 'false',
  }) as HTMLInputElement;
  const generateLabel = h('span', {}, '生成推荐');
  const generateBtn = h('button', {
    type: 'button', class: 'ai-generate', onclick: () => void generate(),
  }, icon(ICONS.star), generateLabel) as HTMLButtonElement;
  const genStatus = h('div', { class: 'ai-gen-status', role: 'status' });
  const cancelBtn = h('button', {
    type: 'button', class: 'ghost small ai-cancel', hidden: true, onclick: cancel,
  }, '取消');
  const gen = h('section', { class: 'ai-gen', 'aria-label': '生成 AI 推荐' },
    h('div', { class: 'ai-gen-row' }, prompt, generateBtn),
    h('div', { class: 'ai-gen-foot' }, genStatus, cancelBtn),
  );
  const resultEl = h('div', { class: 'ai-result' });
  const listsEl = h('div', { class: 'ai-lists' });
  host.append(head, configEl, gen, resultEl, listsEl);

  prompt.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void generate();
  });

  /** 设置抽屉在 shadow root 里，事件不会冒泡到 document；首次 activate 时绑到 app 根节点。 */
  function bindSheetRoot(): void {
    const root = opts.root();
    if (!root || sheetRoot === root) return;
    sheetRoot = root;
    root.addEventListener('margin:sheet', () => {
      if (destroyed || host.hidden) return;
      // 设置页可能刚保存/清除了 key，或改了数据来源；重新读状态，但不自动请求模型。
      void refreshKeyStatus();
      void refreshPlaylists();
    }, { signal: listeners.signal });
  }

  function configWarn(text: string, ...actions: HTMLElement[]): HTMLElement {
    return h('div', { class: 'ai-config-warn', role: 'status' },
      h('p', {}, text),
      actions.length ? h('div', { class: 'ai-config-actions' }, ...actions) : null,
    );
  }

  function renderConfig(): void {
    if (destroyed) return;
    const nodes: Node[] = [
      h('div', { class: 'ai-chips' },
        h('span', { class: 'ai-chip' }, AI_PROVIDER_LABELS[settings.aiProvider]),
        h('span', { class: 'ai-chip' }, settings.aiModel || '默认模型'),
        h('span', { class: 'ai-chip', 'data-on': String(sourceEnabled(settings)) }, sourceText(settings)),
      ),
    ];

    if (keyChecking && hasKey === null) {
      nodes.push(h('p', { class: 'ai-config-info', role: 'status' }, '正在检查 API key…'));
    } else if (keyFailure) {
      nodes.push(configWarn(`暂时无法检查 API key：${keyFailure}`, recheckButton()));
    } else if (hasKey === false) {
      nodes.push(configWarn('去设置里填写 OpenCode API key 后才能生成推荐。', actionButton('去设置')));
    }

    if (!settings.aiConsent) {
      nodes.push(configWarn('使用 AI 推荐前，需要先在设置里同意把观看历史、收藏和关注动态的摘要发送给 AI 服务。', actionButton('去设置')));
    }
    if (!sourceEnabled(settings)) {
      nodes.push(configWarn('至少开启一项数据来源：观看历史、收藏夹或关注动态。', actionButton('去设置')));
    }
    configEl.replaceChildren(...nodes);
  }

  function canGenerate(): boolean {
    return !loading && settings.aiConsent && sourceEnabled(settings) && hasKey !== false && !keyChecking;
  }

  function renderGenerator(): void {
    if (destroyed) return;
    generateBtn.disabled = !canGenerate();
    generateBtn.setAttribute('aria-busy', String(loading));
    generateLabel.textContent = loading ? '生成中…' : '生成推荐';
    cancelBtn.hidden = !loading;
    let text = progress;
    if (!text) {
      if (keyChecking && hasKey === null) text = '正在检查 API key…';
      else if (hasKey === false) text = '配置 API key 后即可生成';
      else if (!settings.aiConsent) text = '同意数据使用后即可生成';
      else if (!sourceEnabled(settings)) text = '至少开启一项数据来源';
      else if (loading) text = '正在准备推荐…';
    }
    genStatus.textContent = text;
  }

  async function refreshKeyStatus(): Promise<void> {
    if (destroyed) return;
    const token = ++keyGen;
    keyChecking = true;
    renderConfig();
    renderGenerator();
    try {
      const reply = await request<AiKeyReply>({ margin: 'ai', op: 'key-status' });
      if (destroyed || token !== keyGen) return;
      if (!reply) {
        hasKey = null;
        keyFailure = '无法连接扩展后台';
      } else if (!reply.ok) {
        hasKey = null;
        keyFailure = reply.error || '返回了无效状态';
      } else {
        hasKey = !!reply.hasKey && !reply.invalidKey;
        keyFailure = '';
      }
    } catch {
      if (!destroyed && token === keyGen) {
        hasKey = null;
        keyFailure = '无法连接扩展后台';
      }
    } finally {
      if (!destroyed && token === keyGen) {
        keyChecking = false;
        renderConfig();
        renderGenerator();
      }
    }
  }

  function renderCardGrid(videos: Video[], emptyText: string): HTMLElement {
    if (!videos.length) return h('div', { class: 'ai-empty-inline' }, emptyText);
    const hide = new Set<string>(settings.homeHide);
    return h('div', { class: 'grid home-grid group-grid ai-grid' },
      ...videos.map((video, index) => videoCard(video, index, { more: true, hide, inlineTime: true })),
    );
  }

  function renderSuggestion(suggestion: AiPlaylistSuggestion, byBvid: Map<string, AiCandidate>): HTMLElement {
    const all: Video[] = [];
    for (const pick of suggestion.items) {
      const candidate = byBvid.get(pick.bvid);
      if (candidate) all.push(candidateVideo(candidate, pick.reason));
    }
    const visible = all.filter((video) => filter.allows(targetOfVideo(video)));
    return h('section', { class: 'ai-suggestion' },
      h('div', { class: 'ai-suggestion-head' },
        h('div', { class: 'ai-suggestion-copy' },
          h('h4', { class: 'ai-suggestion-name' }, suggestion.name),
          suggestion.description ? h('p', { class: 'ai-suggestion-desc' }, suggestion.description) : null,
          h('span', { class: 'ai-suggestion-meta' }, `${all.length} 首 · 本地播放列表`),
        ),
        h('button', {
          type: 'button', class: 'ai-save',
          onclick: () => void saveSuggestion(suggestion),
        }, '保存为本地播放列表'),
      ),
      renderCardGrid(visible, '这些视频当前被过滤条件隐藏；仍可保存完整播放列表。'),
    );
  }

  function renderResult(): void {
    if (destroyed) return;
    stopPreview();
    if (failure) {
      resultEl.replaceChildren(h('div', { class: 'group-empty ai-error', role: 'status' },
        h('p', {}, `生成失败：${failure}`),
        h('div', { class: 'group-empty-actions' },
          h('button', { type: 'button', class: 'ghost small', onclick: () => void generate() }, '重试'),
        ),
      ));
      return;
    }
    if (!result || !context) {
      resultEl.replaceChildren(h('div', { class: 'ai-empty', role: 'status' },
        loading ? '正在收集候选并请求 AI…' : '生成后会在这里显示今日推荐和播放列表建议。',
      ));
      return;
    }

    const byBvid = new Map(context.candidates.map((candidate) => [candidate.bvid, candidate]));
    const recommendations: Video[] = [];
    for (const pick of result.recommendations) {
      const candidate = byBvid.get(pick.bvid);
      if (candidate) recommendations.push(candidateVideo(candidate, pick.reason));
    }
    const visibleRecommendations = recommendations.filter((video) => filter.allows(targetOfVideo(video)));
    const counts = context.counts;
    const sourceCounts = `历史 ${counts.history} · 收藏 ${counts.favorites} · 关注 ${counts.following} · 共 ${context.total} 个候选`;

    const nodes: Node[] = [
      h('section', { class: 'ai-summary', 'aria-label': 'AI 推荐总结' },
        h('p', { class: 'ai-summary-text' }, result.summary || 'AI 没有给出总结。'),
        h('p', { class: 'ai-counts' }, sourceCounts),
        context.partial ? h('p', { class: 'ai-partial' }, '部分来源暂时没有取到，推荐可能不完整。') : null,
      ),
      h('section', { class: 'ai-section', 'aria-labelledby': 'ai-today-title' },
        h('header', { class: 'ai-section-head' },
          h('h3', { class: 'group-name', id: 'ai-today-title' }, '今日推荐'),
          h('span', { class: 'group-count' }, `${visibleRecommendations.length} 个视频`),
        ),
        renderCardGrid(visibleRecommendations, 'AI 推荐的内容都被当前过滤条件隐藏了。'),
      ),
    ];

    if (result.playlists.length) {
      nodes.push(h('section', { class: 'ai-section', 'aria-labelledby': 'ai-suggest-title' },
        h('header', { class: 'ai-section-head' },
          h('h3', { class: 'group-name', id: 'ai-suggest-title' }, '播放列表建议'),
          h('span', { class: 'group-count' }, `${result.playlists.length} 个主题`),
        ),
        h('div', { class: 'ai-suggestions' },
          ...result.playlists.map((suggestion) => renderSuggestion(suggestion, byBvid)),
        ),
      ));
    } else {
      nodes.push(h('section', { class: 'ai-section', 'aria-labelledby': 'ai-suggest-title' },
        h('header', { class: 'ai-section-head' },
          h('h3', { class: 'group-name', id: 'ai-suggest-title' }, '播放列表建议'),
        ),
        h('div', { class: 'ai-empty-inline' }, '这次没有播放列表建议，可以换一个偏好再生成。'),
      ));
    }

    resultEl.replaceChildren(...nodes);
  }

  function playlistNode(playlist: AiPlaylist): HTMLElement {
    const first = playlist.items[0];
    const rows = playlist.items.map((item) => h('li', { class: 'ai-pl-item' },
      h('div', { class: 'ai-pl-item-main' },
        h('a', {
          class: 'ai-pl-item-title', href: `https://www.bilibili.com/video/${item.bvid}`,
          target: '_blank', rel: 'noopener', title: item.title || item.bvid,
        }, item.title || item.bvid),
        h('span', { class: 'ai-pl-item-meta' },
          [item.author, item.duration ? fmtDuration(item.duration) : '', item.reason || ''].filter(Boolean).join(' · ')),
      ),
      h('button', {
        type: 'button', class: 'ai-pl-remove', title: '从播放列表移除',
        onclick: () => void removeItem(playlist, item.bvid),
      }, '移除'),
    ));

    return h('section', { class: 'ai-playlist' },
      h('div', { class: 'ai-pl-head' },
        h('div', { class: 'ai-pl-copy' },
          h('h4', { class: 'ai-pl-name' }, playlist.name),
          playlist.description ? h('p', { class: 'ai-pl-desc' }, playlist.description) : null,
          h('span', { class: 'ai-pl-meta' }, `${playlist.items.length} 首 · 只保存在本机`),
        ),
        h('div', { class: 'ai-pl-actions' },
          h('button', {
            type: 'button', class: 'ghost small', disabled: !first,
            onclick: () => { if (first) openBili(`https://www.bilibili.com/video/${first.bvid}`); },
          }, icon(ICONS.play), '打开第一首'),
          h('button', {
            type: 'button', class: 'ghost small',
            onclick: () => void rename(playlist),
          }, '重命名'),
          h('button', {
            type: 'button', class: 'ghost small danger',
            onclick: () => void removePlaylist(playlist),
          }, '删除'),
        ),
      ),
      playlist.items.length
        ? h('ul', { class: 'ai-pl-items' }, ...rows)
        : h('p', { class: 'ai-pl-empty' }, '列表是空的；可以从上面的建议里再保存一个。'),
    );
  }

  function renderLists(): void {
    if (destroyed) return;
    const nodes: Node[] = [
      h('div', { class: 'ai-section-head ai-lists-head' },
        h('h3', { class: 'group-name' }, '我的 AI 播放列表'),
        h('span', { class: 'group-count' }, '只保存在本机'),
        h('button', {
          type: 'button', class: 'ghost small ai-lists-refresh', title: '刷新本地播放列表',
          onclick: () => void refreshPlaylists(),
        }, icon(ICONS.refresh), '刷新'),
      ),
    ];

    const failureNode = () => h('div', { class: 'ai-empty-inline', role: 'status' },
      `读取本地播放列表失败：${playlistsFailure}`,
      h('button', { type: 'button', class: 'ghost small', onclick: () => void refreshPlaylists() }, '重试'),
    );
    if (!playlists) {
      nodes.push(playlistsFailure
        ? failureNode()
        : h('div', { class: 'ai-empty' }, playlistsLoading ? '正在读取本地播放列表…' : '还没有读取本地播放列表。'));
    } else {
      if (playlistsFailure) nodes.push(failureNode());
      if (!playlists.length) {
        nodes.push(h('div', { class: 'ai-empty' },
          '还没有保存的 AI 播放列表。生成推荐后，点「保存为本地播放列表」即可。'));
      } else {
        nodes.push(...playlists.map(playlistNode));
      }
    }
    listsEl.replaceChildren(...nodes);
  }

  async function refreshPlaylists(): Promise<void> {
    if (destroyed) return;
    const token = ++playlistsGen;
    playlistsLoading = true;
    playlistsFailure = '';
    renderLists();
    try {
      const next = await loadAiPlaylists();
      if (destroyed || token !== playlistsGen) return;
      playlists = next;
    } catch (error) {
      if (destroyed || token !== playlistsGen) return;
      playlistsFailure = (error as Error)?.message || '请稍后再试';
    } finally {
      if (!destroyed && token === playlistsGen) {
        playlistsLoading = false;
        renderLists();
      }
    }
  }

  async function mutatePlaylists(
    task: () => Promise<AiPlaylist[]>, done: string, fail: string,
  ): Promise<void> {
    if (listBusy) {
      toast(opts.root(), '正在处理上一个播放列表操作，请稍候');
      return;
    }
    listBusy = true;
    try {
      const next = await task();
      if (destroyed) return;
      playlists = next;
      playlistsFailure = '';
      renderLists();
      toast(opts.root(), done);
    } catch (error) {
      if (!destroyed) toast(opts.root(), `${fail}：${(error as Error)?.message || '请重试'}`);
    } finally {
      listBusy = false;
    }
  }

  async function saveSuggestion(suggestion: AiPlaylistSuggestion): Promise<void> {
    if (!context) return;
    const byBvid = new Map(context.candidates.map((candidate) => [candidate.bvid, candidate]));
    const items: AiPlaylistItem[] = [];
    for (const pick of suggestion.items) {
      const candidate = byBvid.get(pick.bvid);
      if (candidate) items.push(playlistItem(candidate, pick.reason));
    }
    if (!items.length) {
      toast(opts.root(), '这个建议里没有可保存的视频');
      return;
    }
    await mutatePlaylists(
      () => createAiPlaylist(suggestion.name, suggestion.description, items),
      `已保存「${suggestion.name}」到本地播放列表`,
      '保存失败',
    );
  }

  async function rename(playlist: AiPlaylist): Promise<void> {
    const value = window.prompt('重命名播放列表', playlist.name);
    if (value === null) return;
    const name = value.trim();
    if (!name || name === playlist.name) return;
    await mutatePlaylists(
      () => renameAiPlaylist(playlist.id, name),
      `已重命名为「${name}」`,
      '重命名失败',
    );
  }

  async function removePlaylist(playlist: AiPlaylist): Promise<void> {
    if (!confirm(`删除播放列表「${playlist.name}」？\n这只影响本机，无法恢复。`)) return;
    await mutatePlaylists(
      () => deleteAiPlaylist(playlist.id),
      `已删除「${playlist.name}」`,
      '删除失败',
    );
  }

  async function removeItem(playlist: AiPlaylist, bvid: string): Promise<void> {
    await mutatePlaylists(
      () => removeAiPlaylistItem(playlist.id, bvid),
      '已从播放列表移除',
      '移除失败',
    );
  }

  async function generate(): Promise<void> {
    if (destroyed || loading) return;
    settings = getSettings();
    if (!canGenerate()) {
      renderConfig();
      renderGenerator();
      return;
    }

    const token = ++generation;
    controller?.abort();
    const ac = new AbortController();
    controller = ac;
    loading = true;
    failure = '';
    progress = '正在检查 API key…';
    host.setAttribute('aria-busy', 'true');
    renderGenerator();
    renderResult();

    const preference = prompt.value.trim();

    try {
      const status = await request<AiKeyReply>({ margin: 'ai', op: 'key-status' });
      if (destroyed || token !== generation) return;
      if (!status) throw new Error('无法连接扩展后台，请刷新页面后重试');
      if (!status.ok) throw new Error(status.error || '无法检查 API key');
      if (!status.hasKey || status.invalidKey) {
        hasKey = false;
        keyFailure = '';
        throw new Error(status.invalidKey
          ? 'API key 含中文、空格或其他非法字符，请到设置里清除后只粘贴 key 本身'
          : '还没有配置 OpenCode API key，请到设置里填写');
      }
      hasKey = true;
      keyFailure = '';

      progress = '正在收集观看历史、收藏和关注动态的摘要…';
      renderGenerator();
      const nextContext = await collectAiContext(settings, ac.signal);
      if (destroyed || token !== generation) return;

      progress = `已收集 ${nextContext.total} 个候选，正在请求 ${AI_PROVIDER_LABELS[settings.aiProvider]}…`;
      renderGenerator();
      const reply = await request<AiGenerateReply>({
        margin: 'ai', op: 'generate',
        provider: settings.aiProvider, model: settings.aiModel,
        candidates: nextContext.candidates, prompt: preference,
      });
      if (destroyed || token !== generation) return;
      if (!reply) throw new Error('AI 服务没有响应，请稍后重试');
      if (!reply.ok || !reply.content) throw new Error(reply.error || 'AI 没有返回内容');

      const plan = parseAiPlan(reply.content, nextContext.candidates);
      if (destroyed || token !== generation) return;
      context = nextContext;
      result = plan;
      failure = '';
      progress = `已生成 ${plan.recommendations.length} 条推荐 · ${plan.playlists.length} 个播放列表建议`;
    } catch (error) {
      if (destroyed || token !== generation || ac.signal.aborted) return;
      failure = error instanceof AiLoginError
        ? '请先登录 B 站后再生成推荐。'
        : (error as Error)?.message || '生成失败，请稍后再试';
      progress = '';
    } finally {
      if (!destroyed && token === generation) {
        loading = false;
        controller = null;
        host.removeAttribute('aria-busy');
        renderConfig();
        renderGenerator();
        renderResult();
      }
    }
  }

  function cancel(): void {
    if (!loading) return;
    generation++;
    controller?.abort();
    controller = null;
    loading = false;
    failure = '';
    progress = '已取消本次生成';
    host.removeAttribute('aria-busy');
    renderGenerator();
    renderResult();
  }

  function activate(): void {
    if (destroyed) return;
    settings = getSettings();
    bindSheetRoot();
    renderConfig();
    renderGenerator();
    renderResult();
    void refreshKeyStatus();
    void refreshPlaylists();
  }

  function update(next: Settings): void {
    if (destroyed) return;
    const prev = settings;
    settings = next;
    const configChanged = aiConfigKey(prev) !== aiConfigKey(next);
    renderConfig();
    renderGenerator();
    if (configChanged) void refreshKeyStatus();
    if (prev.homeHide.join() !== next.homeHide.join() || prev.hoverPreview !== next.hoverPreview) {
      renderResult();
    }
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    generation++;
    keyGen++;
    playlistsGen++;
    controller?.abort();
    controller = null;
    listeners.abort();
    offFilter();
    stopPreview();
    host.removeAttribute('aria-busy');
    host.replaceChildren();
  }

  renderConfig();
  renderGenerator();
  renderResult();
  renderLists();

  return { el: host, activate, update, destroy };
}
