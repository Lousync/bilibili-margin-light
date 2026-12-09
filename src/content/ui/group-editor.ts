import { followedUps, GroupLoginError, type FollowedUp } from '../api/follow-groups';
import { newHomeGroupId, type HomeGroup, type Settings } from '../../shared/settings';
import { h, icon, ICONS } from '../dom';

export interface GroupEditor {
  el: HTMLElement;
  sync(s: Settings): void;
}

interface GroupEditorOptions {
  get: () => Settings;
  /** 保存 homeGroups；失败时由调用方提示，编辑器自己也会显示行内状态。 */
  save: (patch: { homeGroups: HomeGroup[] }) => Promise<unknown>;
}

const MAX_NAME = 24;

/**
 * 设置页里的首页手动分组编辑器：左侧的分组列表 + 展开的编辑面板。
 * 只读取关注列表的昵称/头像元数据，用于把 UP 勾进分组，不读取视频标题。
 */
export function createGroupEditor({ get, save }: GroupEditorOptions): GroupEditor {
  let groups = get().homeGroups;
  let editing: string | null = null; // null = 未编辑；'' = 新建
  let draftMids = new Set<string>();
  let ups: FollowedUp[] = [];
  let upRows: { mid: string; name: string; box: HTMLInputElement; row: HTMLElement }[] = [];
  let loadState: 'loading' | 'ready' | 'login' | 'error' = 'loading';
  let loadRun = 0;
  let busy = false;
  let armedBtn: HTMLButtonElement | null = null;
  let armedTimer = 0;
  let paintedKey = '';

  const status = h('p', { class: 'hg-status', role: 'status', 'aria-live': 'polite' });
  const retryBtn = h('button', { type: 'button', class: 'ghost small' }, '刷新关注') as HTMLButtonElement;
  const newBtn = h('button', { type: 'button', class: 'ghost small' }, icon(ICONS.plus), h('span', {}, '新建分组')) as HTMLButtonElement;
  const list = h('div', { class: 'hg-groups', role: 'list', 'aria-label': '首页分组' });
  const top = h('div', { class: 'hg-top' }, status, h('div', { class: 'hg-top-acts' }, retryBtn, newBtn));

  const editTitle = h('span', { class: 'hg-edit-title' }, '新建分组');
  const selectedNote = h('small', { class: 'hg-selected' }, '已选 0 位');
  const nameIn = h('input', {
    type: 'text', class: 'hg-input', maxlength: String(MAX_NAME), placeholder: '分组名称，例如「常看的 UP」',
    'aria-label': '分组名称', autocomplete: 'off', spellcheck: 'false',
  }) as HTMLInputElement;
  const searchIn = h('input', {
    type: 'search', class: 'hg-input hg-search', placeholder: '搜索关注的 UP', 'aria-label': '搜索关注的 UP',
    autocomplete: 'off', spellcheck: 'false',
  }) as HTMLInputElement;
  const upsBox = h('div', { class: 'hg-ups', role: 'group', 'aria-label': '选择关注的 UP' });
  const saveBtn = h('button', { type: 'button', class: 'ghost small' }, '保存') as HTMLButtonElement;
  const cancelBtn = h('button', { type: 'button', class: 'ghost small' }, '取消') as HTMLButtonElement;
  const edit = h('div', { class: 'hg-edit', hidden: true },
    h('div', { class: 'hg-edit-head' }, editTitle, selectedNote),
    h('label', { class: 'hg-field' },
      h('span', { class: 'hg-field-label' }, '名称'), nameIn),
    h('label', { class: 'hg-field' }, icon(ICONS.search), searchIn),
    upsBox,
    h('div', { class: 'hg-edit-foot' }, h('small', { class: 'hg-hint' }, '只读取关注 UP 的昵称和头像'),
      h('div', { class: 'hg-edit-acts' }, cancelBtn, saveBtn)));

  const el = h('div', { class: 'hg' }, top, list, edit);

  const say = (text: string, tone: 'muted' | 'ok' | 'error' = 'muted') => {
    status.textContent = text;
    status.dataset.tone = tone;
  };

  function disarm() {
    window.clearTimeout(armedTimer);
    if (armedBtn) {
      armedBtn.textContent = '删除';
      delete armedBtn.dataset.armed;
    }
    armedBtn = null;
  }

  function armDelete(id: string, btn: HTMLButtonElement) {
    if (armedBtn === btn) {
      disarm();
      void removeGroup(id);
      return;
    }
    disarm();
    armedBtn = btn;
    btn.textContent = '确认删除';
    btn.dataset.armed = '';
    armedTimer = window.setTimeout(() => { if (armedBtn === btn) disarm(); }, 3500);
  }

  function groupRow(group: HomeGroup, index: number): HTMLElement {
    const up = h('button', {
      type: 'button', class: 'hg-ibtn', title: '上移', 'aria-label': `上移 ${group.name}`,
      'data-focus': `up:${group.id}`, disabled: index === 0,
      onclick: () => void moveGroup(index, -1),
    }, icon(ICONS.arrowUp));
    const down = h('button', {
      type: 'button', class: 'hg-ibtn', title: '下移', 'aria-label': `下移 ${group.name}`,
      'data-focus': `down:${group.id}`, disabled: index === groups.length - 1,
      onclick: () => void moveGroup(index, 1),
    }, icon(ICONS.arrowDown));
    const del = h('button', {
      type: 'button', class: 'hg-link hg-del', title: `删除 ${group.name}`, 'aria-label': `删除分组 ${group.name}`,
      'data-focus': `del:${group.id}`,
    }, '删除') as HTMLButtonElement;
    del.addEventListener('click', () => armDelete(group.id, del));
    const row = h('div', { class: 'hg-group', role: 'listitem' },
      h('span', { class: 'hg-group-name', title: group.name }, group.name),
      h('span', { class: 'hg-group-count' }, `${group.mids.length} 位 UP`),
      h('span', { class: 'hg-acts' },
        up, down,
        h('button', {
          type: 'button', class: 'hg-link', title: `编辑 ${group.name}`, 'aria-label': `编辑分组 ${group.name}`,
          'data-focus': `edit:${group.id}`, onclick: () => openEdit(group.id),
        }, '编辑'),
        del));
    if (editing === group.id) row.dataset.editing = '';
    return row;
  }

  function paintGroups() {
    const key = JSON.stringify([groups, editing]);
    if (key === paintedKey) return;
    paintedKey = key;
    disarm();
    if (!groups.length) {
      list.replaceChildren(h('p', { class: 'hg-empty' }, '还没有分组。点「新建分组」，把常看的 UP 放进来；首页会按分组分别显示成一行。'));
      return;
    }
    const root = list.getRootNode() as Document | ShadowRoot;
    const active = root.activeElement as HTMLElement | null;
    const focusKey = active && list.contains(active) ? active.dataset.focus ?? '' : '';
    list.replaceChildren(...groups.map(groupRow));
    if (focusKey) list.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus({ preventScroll: true });
  }

  function paintChecks() {
    for (const item of upRows) item.box.checked = draftMids.has(item.mid);
    selectedNote.textContent = `已选 ${draftMids.size} 位`;
  }

  function filterUps() {
    const query = searchIn.value.trim().toLowerCase();
    for (const item of upRows) item.row.hidden = !!query && !item.name.includes(query);
  }

  function avatarFallback(name: string): HTMLElement {
    return h('span', { class: 'hg-face hg-face-empty', 'aria-hidden': 'true' }, (name || '?').slice(0, 1));
  }

  function renderUps() {
    upRows = [];
    if (loadState === 'loading') {
      upsBox.replaceChildren(h('p', { class: 'hg-ups-empty' }, '正在读取关注列表…'));
      return;
    }
    if (loadState === 'login') {
      upsBox.replaceChildren(h('p', { class: 'hg-ups-empty' }, '登录 B 站后即可勾选关注的 UP。'));
      return;
    }
    if (loadState === 'error') {
      upsBox.replaceChildren(h('p', { class: 'hg-ups-empty' }, '关注列表加载失败，点上方「重新加载」再试。'));
      return;
    }
    if (!ups.length) {
      upsBox.replaceChildren(h('p', { class: 'hg-ups-empty' }, '还没有关注任何 UP，先去 B 站关注几位吧。'));
      return;
    }
    upRows = ups.map((up) => {
      const mid = String(up.mid);
      const name = up.name || `UID ${mid}`;
      const box = h('input', { type: 'checkbox', value: mid }) as HTMLInputElement;
      box.checked = draftMids.has(mid);
      box.addEventListener('change', () => {
        if (box.checked) draftMids.add(mid);
        else draftMids.delete(mid);
        selectedNote.textContent = `已选 ${draftMids.size} 位`;
      });
      let face: HTMLElement;
      if (up.face) {
        const img = h('img', {
          class: 'hg-face', src: up.face, alt: '', loading: 'lazy', decoding: 'async', width: '22', height: '22',
        });
        img.addEventListener('error', () => img.replaceWith(avatarFallback(up.name)), { once: true });
        face = img;
      } else {
        face = avatarFallback(up.name);
      }
      const row = h('label', { class: 'hg-up' }, box, face, h('span', { class: 'hg-up-name', title: name }, name));
      return { mid, name: name.toLowerCase(), box, row };
    });
    upsBox.replaceChildren(...upRows.map((item) => item.row));
    paintChecks();
    filterUps();
  }

  function openEdit(id: string | null) {
    editing = id;
    const group = id ? groups.find((item) => item.id === id) : undefined;
    editTitle.textContent = group ? '编辑分组' : '新建分组';
    nameIn.value = group?.name ?? '';
    draftMids = new Set(group?.mids ?? []);
    searchIn.value = '';
    edit.hidden = false;
    paintGroups();
    paintChecks();
    filterUps();
    say(group ? `正在编辑「${group.name}」` : '新建分组：填写名称并勾选 UP');
    nameIn.focus({ preventScroll: true });
    edit.scrollIntoView({ block: 'nearest' });
  }

  function closeEdit() {
    const root = edit.getRootNode() as Document | ShadowRoot;
    const hadFocus = edit.contains(root.activeElement);
    editing = null;
    edit.hidden = true;
    paintGroups();
    if (hadFocus) newBtn.focus({ preventScroll: true });
  }

  async function persist(next: HomeGroup[], message: string): Promise<boolean> {
    if (busy) return false;
    busy = true;
    saveBtn.disabled = true;
    newBtn.disabled = true;
    try {
      await save({ homeGroups: next });
      groups = next;
      paintGroups();
      say(message, 'ok');
      return true;
    } catch {
      say('保存失败，请重试', 'error');
      return false;
    } finally {
      busy = false;
      saveBtn.disabled = false;
      newBtn.disabled = false;
    }
  }

  async function commitEdit() {
    if (busy) return;
    const name = nameIn.value.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);
    if (!name) {
      say('请先填写分组名称', 'error');
      nameIn.focus({ preventScroll: true });
      return;
    }
    const id = editing ? editing : newHomeGroupId();
    const group: HomeGroup = { id, name, mids: [...draftMids] };
    const next = editing && groups.some((item) => item.id === editing)
      ? groups.map((item) => (item.id === editing ? group : item))
      : [...groups, group];
    if (await persist(next, editing ? '分组已保存' : '分组已创建')) closeEdit();
  }

  async function removeGroup(id: string) {
    const next = groups.filter((item) => item.id !== id);
    if (await persist(next, '分组已删除') && editing === id) closeEdit();
  }

  async function moveGroup(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= groups.length) return;
    const next = [...groups];
    [next[index], next[target]] = [next[target], next[index]];
    await persist(next, '分组顺序已保存');
  }

  async function loadUps(refresh = false) {
    const run = ++loadRun;
    loadState = 'loading';
    retryBtn.hidden = true;
    say('正在读取关注列表…');
    renderUps();
    try {
      const result = await followedUps(undefined, refresh);
      if (run !== loadRun) return;
      ups = result.list;
      loadState = 'ready';
      if (!ups.length) {
        say('还没有关注任何 UP，先去 B 站关注几位吧');
      } else {
        const partial = result.partial || ups.length < result.total ? `（已加载 ${ups.length} / ${result.total} 位）` : '';
        say(`已关注 ${result.total || ups.length} 位 UP${partial}`);
      }
    } catch (error) {
      if (run !== loadRun) return;
      ups = [];
      if (error instanceof GroupLoginError) {
        loadState = 'login';
        say('未登录 B 站：登录后显示关注列表', 'error');
      } else {
        loadState = 'error';
        say('关注列表加载失败，请重试', 'error');
      }
    } finally {
      if (run === loadRun) {
        retryBtn.hidden = false;
        retryBtn.textContent = loadState === 'ready' ? '刷新关注' : '重新加载';
        renderUps();
        if (editing !== null) {
          paintChecks();
          filterUps();
        }
      }
    }
  }

  newBtn.addEventListener('click', () => openEdit(''));
  retryBtn.addEventListener('click', () => void loadUps(true));
  saveBtn.addEventListener('click', () => void commitEdit());
  cancelBtn.addEventListener('click', closeEdit);
  searchIn.addEventListener('input', filterUps);
  nameIn.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void commitEdit();
  });
  edit.addEventListener('keydown', (event) => {
    if (!(event instanceof KeyboardEvent) || event.key !== 'Escape' || event.isComposing) return;
    event.stopPropagation();
    if (searchIn.value) {
      searchIn.value = '';
      filterUps();
      return;
    }
    closeEdit();
  });

  paintGroups();
  renderUps();
  void loadUps();

  return {
    el,
    sync(s) {
      groups = s.homeGroups;
      paintGroups();
      if (editing !== null) paintChecks();
    },
  };
}
