import type { Settings } from '../../shared/settings';
import { folders, type Folder } from '../api/fav';
import { fmtCount, h, icon, ICONS } from '../dom';

export interface FavPicker {
  el: HTMLElement;
  sync(s: Settings): void;
}

interface FavPickerOptions {
  get: () => Settings;
  /** 保存 homeFavFolders；类型放宽，设置页直接传 save。 */
  save: (patch: { homeFavFolders: string[] }) => Promise<unknown>;
}

interface FavRow {
  id: string;
  /** 小写名称，用于本地搜索 */
  key: string;
  row: HTMLElement;
  box: HTMLInputElement;
}

type LoadState = 'loading' | 'ready' | 'login' | 'error';

const PAGE_SIZE = 50;
const MAX_PAGES = 5;

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * 设置页里的首页收藏夹选择器：只读取收藏夹名称、封面和视频数等元数据，
 * 不请求收藏夹内的视频。勾选后立即保存，首页「收藏夹」标签按这里的顺序显示区块。
 */
export function createFavPicker({ get, save }: FavPickerOptions): FavPicker {
  let selected = [...get().homeFavFolders];
  let all: Folder[] = [];
  let rows: FavRow[] = [];
  let loadState: LoadState = 'loading';
  let loadRun = 0;
  let busy = false;
  let writes = 0;
  let revision = 0;
  /** 保存往返期间收到的外部同步；等这一轮保存全部结束后再应用 */
  let deferredSync: string[] | null = null;
  const burstKeys = new Set<string>();

  const summary = h('span', { class: 'hf-summary' });
  const status = h('p', { class: 'hf-status', role: 'status', 'aria-live': 'polite' });
  const refreshLabel = h('span', {}, '刷新');
  const refreshBtn = h('button', { type: 'button', class: 'ghost small', onclick: () => void load(true) },
    icon(ICONS.refresh), refreshLabel);
  const selectAllBtn = h('button', { type: 'button', class: 'ghost small', onclick: () => selectVisible() }, '全选');
  const clearBtn = h('button', { type: 'button', class: 'ghost small', onclick: () => clearSelected() }, '清空');
  const top = h('div', { class: 'hf-top' },
    summary,
    h('div', { class: 'hf-acts' }, refreshBtn, selectAllBtn, clearBtn));

  const searchIn = h('input', {
    type: 'search', class: 'hf-search-in', placeholder: '搜索收藏夹', 'aria-label': '搜索收藏夹',
    autocomplete: 'off', spellcheck: 'false',
  }) as HTMLInputElement;
  const searchBox = h('label', { class: 'hf-search' }, icon(ICONS.search), searchIn);

  const list = h('div', { class: 'hf-list', role: 'group', 'aria-label': '首页收藏夹' });
  const noMatch = h('p', { class: 'hf-state', hidden: true }, '没有匹配的收藏夹。');
  const el = h('div', { class: 'hf' }, top, searchBox, status, list, noMatch);

  const setStatus = (text: string, tone: 'muted' | 'error' = 'muted') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  const baseStatus = () => {
    if (loadState === 'login') return '未登录 B 站：登录后即可选择自己的收藏夹。';
    if (loadState === 'error') return '收藏夹加载失败，请重试。';
    if (loadState === 'loading') return '正在读取收藏夹…';
    if (!all.length) return '还没有收藏夹。先在 B 站收藏几个视频，再回来刷新。';
    return `共 ${all.length} 个收藏夹，勾选后显示在首页「收藏夹」标签。`;
  };

  const stateBox = (text: string, action?: HTMLElement) => h('div', { class: 'hf-state' },
    h('p', {}, text), action ?? null);

  function paintSummary() {
    summary.textContent = `已选 ${selected.length} 个收藏夹`;
  }

  function paintChrome() {
    const hasList = loadState === 'ready' && all.length > 0;
    searchBox.hidden = !hasList;
    selectAllBtn.hidden = !hasList;
    clearBtn.hidden = !hasList;
    refreshBtn.disabled = busy;
    refreshLabel.textContent = busy ? '加载中…' : '刷新';
  }

  function paintChecks() {
    for (const item of rows) item.box.checked = selected.includes(item.id);
  }

  function applyFilter() {
    if (loadState !== 'ready' || !rows.length) {
      noMatch.hidden = true;
      return;
    }
    const query = searchIn.value.trim().toLowerCase();
    let shown = 0;
    for (const item of rows) {
      const hide = !!query && !item.key.includes(query);
      item.row.hidden = hide;
      if (!hide) shown++;
    }
    const noHit = !!query && shown === 0;
    list.hidden = noHit;
    noMatch.hidden = !noHit;
  }

  function coverOf(folder: Folder): HTMLElement {
    const fallback = () => h('span', { class: 'hf-cover hf-cover-empty', 'aria-hidden': 'true' },
      (folder.title || '收').slice(0, 1));
    if (!folder.cover) return fallback();
    const img = h('img', {
      class: 'hf-cover', src: folder.cover, alt: '', loading: 'lazy', decoding: 'async', width: '52', height: '32',
    });
    img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
    return img;
  }

  function buildRows() {
    rows = all.map((folder) => {
      const id = String(folder.id);
      const title = folder.title || '未命名收藏夹';
      const box = h('input', { type: 'checkbox', class: 'hf-check', value: id, 'aria-label': title }) as HTMLInputElement;
      box.checked = selected.includes(id);
      box.addEventListener('change', () => toggle(id, box.checked));
      const meta = h('span', { class: 'hf-meta' },
        h('span', {}, `${fmtCount(Math.max(0, folder.count || 0))} 个视频`),
        folder.isPrivate ? h('span', { class: 'hf-badge' }, '私密') : null,
        folder.isDefault ? h('span', { class: 'hf-badge hf-badge-muted' }, '默认') : null);
      const row = h('label', { class: 'hf-item' },
        box,
        coverOf(folder),
        h('span', { class: 'hf-info' },
          h('span', { class: 'hf-name', title }, title),
          meta));
      return { id, key: title.toLowerCase(), row, box };
    });
  }

  function renderList() {
    rows = [];
    noMatch.hidden = true;
    list.hidden = false;
    if (loadState === 'loading') {
      list.replaceChildren(stateBox('正在读取收藏夹…'));
      return;
    }
    if (loadState === 'login') {
      list.replaceChildren(stateBox('未登录 B 站：登录后即可选择自己的收藏夹。'));
      return;
    }
    if (loadState === 'error') {
      const retry = h('button', { type: 'button', class: 'ghost small', onclick: () => void load(true) }, '重新加载');
      list.replaceChildren(stateBox('收藏夹加载失败，请检查网络后重试。', retry));
      return;
    }
    if (!all.length) {
      list.replaceChildren(stateBox('还没有收藏夹。先去 B 站收藏几个视频，再点「刷新」。'));
      return;
    }
    buildRows();
    list.replaceChildren(...rows.map((item) => item.row));
    applyFilter();
  }

  function persist() {
    const rev = ++revision;
    const snapshot = [...selected];
    const key = snapshot.join(',');
    writes++;
    burstKeys.add(key);
    paintSummary();
    void save({ homeFavFolders: snapshot }).then(() => {
      if (rev === revision) setStatus(baseStatus());
    }).catch(() => {
      if (rev !== revision) return;
      selected = [...get().homeFavFolders];
      paintSummary();
      paintChecks();
      setStatus('收藏夹选择保存失败，请重试。', 'error');
    }).finally(() => {
      writes--;
      if (writes > 0) return;
      // 这一轮保存期间的同步：自己的回写忽略，真正的外部变化补上
      const deferred = deferredSync;
      deferredSync = null;
      if (deferred && !burstKeys.has(deferred.join(',')) && !sameIds(selected, deferred)) {
        selected = deferred;
        paintSummary();
        paintChecks();
      }
      burstKeys.clear();
    });
  }

  function toggle(id: string, on: boolean) {
    if (on) {
      if (!selected.includes(id)) selected = [...selected, id];
    } else {
      selected = selected.filter((item) => item !== id);
    }
    paintSummary();
    paintChecks();
    persist();
  }

  function selectVisible() {
    const query = searchIn.value.trim().toLowerCase();
    const ids = rows.filter((item) => !query || item.key.includes(query)).map((item) => item.id);
    const add = ids.filter((id) => !selected.includes(id));
    if (!add.length) return;
    selected = [...selected, ...add];
    paintSummary();
    paintChecks();
    persist();
  }

  function clearSelected() {
    if (!selected.length) return;
    selected = [];
    paintSummary();
    paintChecks();
    persist();
  }

  async function load(refresh: boolean) {
    if (busy) return;
    const run = ++loadRun;
    const hadData = all.length > 0;
    const found: Folder[] = [];
    const seen = new Set<string>();
    busy = true;
    loadState = hadData ? 'ready' : 'loading';
    if (!hadData) renderList();
    paintChrome();
    setStatus(hadData ? '正在刷新收藏夹…' : '正在读取收藏夹…');

    try {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const part = await folders(refresh && page === 1, page);
        if (run !== loadRun) return;
        if (part === null) {
          all = [];
          loadState = 'login';
          renderList();
          setStatus(baseStatus(), 'error');
          return;
        }
        for (const folder of part) {
          const id = String(folder.id);
          if (seen.has(id)) continue;
          seen.add(id);
          found.push(folder);
        }
        if (part.length < PAGE_SIZE) break;
      }
      all = found;
      loadState = 'ready';
      renderList();
      setStatus(baseStatus());
    } catch {
      if (run !== loadRun) return;
      if (found.length) {
        all = found;
        loadState = 'ready';
        renderList();
        setStatus('部分收藏夹加载失败，可点「刷新」重试。', 'error');
      } else if (all.length) {
        loadState = 'ready';
        setStatus('刷新失败，仍显示上次的收藏夹，可重试。', 'error');
      } else {
        loadState = 'error';
        renderList();
        setStatus('收藏夹加载失败，请重试。', 'error');
      }
    } finally {
      if (run === loadRun) {
        busy = false;
        paintChrome();
      }
    }
  }

  searchIn.addEventListener('input', applyFilter);

  paintSummary();
  paintChrome();
  renderList();
  void load(false);

  return {
    el,
    sync(s) {
      const next = [...s.homeFavFolders];
      // 保存往返期间以本地勾选为准，避免连续点击被较早的回写覆盖。
      if (writes > 0) { deferredSync = next; return; }
      if (sameIds(selected, next)) return;
      selected = next;
      paintSummary();
      paintChecks();
    },
  };
}
