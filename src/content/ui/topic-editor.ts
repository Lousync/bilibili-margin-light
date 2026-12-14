import {
  HOME_TOPIC_LIMIT, HOME_TOPIC_SOURCES_LIMIT, newHomeTopicId,
  type HomeTopic, type HomeTopicSource, type Settings,
} from '../../shared/settings';
import { resolveTopicInput } from '../api/topics';
import { h, icon, ICONS } from '../dom';

export interface TopicEditor {
  el: HTMLElement;
  sync(s: Settings): void;
}

interface TopicEditorOptions {
  get: () => Settings;
  save: (patch: { homeTopics: HomeTopic[] }) => Promise<unknown>;
}

const MAX_NAME = 24;

const sourceMeta = (source: HomeTopicSource): string =>
  source.kind === 'video' ? '单集视频' : `${source.kind === 'season' ? '合集' : '系列'} · ${source.total || '?'} 集`;

const sourceKey = (source: Pick<HomeTopicSource, 'kind' | 'mid' | 'sid'>): string =>
  `${source.kind}:${source.mid}:${source.sid}`;

/**
 * 设置页里的首页主题编辑器：主题 = 多个课程合集 / 系列 / 单集。
 * 只读取公开的合集目录和视频标题，用来给来源命名；不修改 B 站数据。
 */
export function createTopicEditor({ get, save }: TopicEditorOptions): TopicEditor {
  let topics = get().homeTopics;
  let editing: string | null = null; // null = 未编辑；'' = 新建
  let draftSources: HomeTopicSource[] = [];
  let busy = false;
  let addRun = 0;
  let addController: AbortController | null = null;
  let pending: { collection: HomeTopicSource; video: HomeTopicSource } | null = null;
  let armedBtn: HTMLButtonElement | null = null;
  let armedTimer = 0;
  let paintedKey = '';

  const status = h('p', { class: 'ht-status', role: 'status', 'aria-live': 'polite' });
  const newBtn = h('button', { type: 'button', class: 'ghost small' }, icon(ICONS.plus), h('span', {}, '新建主题')) as HTMLButtonElement;
  const list = h('div', { class: 'ht-list', role: 'list', 'aria-label': '首页主题' });
  const top = h('div', { class: 'ht-top' }, status, h('div', { class: 'ht-top-acts' }, newBtn));

  const editTitle = h('span', { class: 'ht-edit-title' }, '新建主题');
  const nameIn = h('input', {
    type: 'text', class: 'ht-input', maxlength: String(MAX_NAME),
    placeholder: '主题名称，例如「考研数学」「Rust 学习」', 'aria-label': '主题名称',
    autocomplete: 'off', spellcheck: 'false',
  }) as HTMLInputElement;
  const sourcesBox = h('div', { class: 'ht-sources', role: 'group', 'aria-label': '主题来源' });
  const addIn = h('input', {
    type: 'text', class: 'ht-add-in ht-input',
    placeholder: '粘贴合集/系列链接、视频链接，或直接输入 BV 号',
    'aria-label': '添加主题来源', autocomplete: 'off', spellcheck: 'false',
  }) as HTMLInputElement;
  const addBtn = h('button', { type: 'button', class: 'ghost small' }, '添加') as HTMLButtonElement;
  const choiceBox = h('div', { class: 'ht-choice', hidden: true });
  const saveBtn = h('button', { type: 'button', class: 'ghost small' }, '保存') as HTMLButtonElement;
  const cancelBtn = h('button', { type: 'button', class: 'ghost small' }, '取消') as HTMLButtonElement;
  const edit = h('div', { class: 'ht-edit', hidden: true },
    h('div', { class: 'ht-edit-head' }, editTitle, h('small', { class: 'ht-selected' }, '0 个来源')),
    h('label', { class: 'ht-field' }, h('span', { class: 'ht-field-label' }, '名称'), nameIn),
    h('div', { class: 'ht-add' }, addIn, addBtn),
    choiceBox,
    sourcesBox,
    h('div', { class: 'ht-edit-foot' },
      h('small', { class: 'ht-hint' }, '合集/系列会按集数顺序显示；支持多个来源，适合考研多门课'),
      h('div', { class: 'ht-edit-acts' }, cancelBtn, saveBtn)));

  const el = h('div', { class: 'ht' }, top, list, edit);
  const selectedNote = edit.querySelector<HTMLElement>('.ht-selected')!;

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
      void removeTopic(id);
      return;
    }
    disarm();
    armedBtn = btn;
    btn.textContent = '确认删除';
    btn.dataset.armed = '';
    armedTimer = window.setTimeout(() => { if (armedBtn === btn) disarm(); }, 3500);
  }

  function topicRow(topic: HomeTopic, index: number): HTMLElement {
    const up = h('button', {
      type: 'button', class: 'ht-ibtn', title: '上移', 'aria-label': `上移 ${topic.name}`,
      disabled: index === 0, onclick: () => void moveTopic(index, -1),
    }, icon(ICONS.arrowUp));
    const down = h('button', {
      type: 'button', class: 'ht-ibtn', title: '下移', 'aria-label': `下移 ${topic.name}`,
      disabled: index === topics.length - 1, onclick: () => void moveTopic(index, 1),
    }, icon(ICONS.arrowDown));
    const del = h('button', {
      type: 'button', class: 'ht-link ht-del', title: `删除 ${topic.name}`, 'aria-label': `删除主题 ${topic.name}`,
    }, '删除') as HTMLButtonElement;
    del.addEventListener('click', () => armDelete(topic.id, del));
    const row = h('div', { class: 'ht-topic', role: 'listitem' },
      h('span', { class: 'ht-topic-name', title: topic.name }, topic.name),
      h('span', { class: 'ht-topic-count' }, `${topic.sources.length} 个来源`),
      h('span', { class: 'ht-acts' },
        up, down,
        h('button', {
          type: 'button', class: 'ht-link', title: `编辑 ${topic.name}`, 'aria-label': `编辑主题 ${topic.name}`,
          onclick: () => openEdit(topic.id),
        }, '编辑'),
        del));
    if (editing === topic.id) row.dataset.editing = '';
    return row;
  }

  function paintTopics() {
    const key = JSON.stringify([topics, editing]);
    if (key === paintedKey) return;
    paintedKey = key;
    disarm();
    if (!topics.length) {
      list.replaceChildren(h('p', { class: 'ht-empty' },
        '还没有主题。点「新建主题」，把课程合集、系列或单个视频放进来；它们会按主题成组显示在首页。'));
      return;
    }
    list.replaceChildren(...topics.map(topicRow));
  }

  function coverOf(source: HomeTopicSource): HTMLElement {
    const fallback = () => h('span', { class: 'ht-cover ht-cover-empty', 'aria-hidden': 'true' },
      (source.name || '主').slice(0, 1));
    if (!source.cover) return fallback();
    const img = h('img', {
      class: 'ht-cover', src: source.cover, alt: '', loading: 'lazy', decoding: 'async', width: '48', height: '30',
    });
    img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
    return img;
  }

  function sourceRow(source: HomeTopicSource, index: number): HTMLElement {
    const up = h('button', {
      type: 'button', class: 'ht-ibtn', title: '上移', 'aria-label': `上移 ${source.name}`,
      disabled: index === 0, onclick: () => moveSource(index, -1),
    }, icon(ICONS.arrowUp));
    const down = h('button', {
      type: 'button', class: 'ht-ibtn', title: '下移', 'aria-label': `下移 ${source.name}`,
      disabled: index === draftSources.length - 1, onclick: () => moveSource(index, 1),
    }, icon(ICONS.arrowDown));
    return h('div', { class: 'ht-source' },
      coverOf(source),
      h('span', { class: 'ht-source-info' },
        h('span', { class: 'ht-source-name', title: source.name }, source.name),
        h('span', { class: 'ht-source-meta' }, sourceMeta(source))),
      h('span', { class: 'ht-acts' },
        up, down,
        h('button', {
          type: 'button', class: 'ht-link', title: `移除 ${source.name}`, 'aria-label': `移除来源 ${source.name}`,
          onclick: () => removeSource(index),
        }, '移除')));
  }

  function paintSources() {
    selectedNote.textContent = `${draftSources.length} 个来源`;
    if (!draftSources.length) {
      sourcesBox.replaceChildren(h('p', { class: 'ht-sources-empty' }, '还没有来源。粘贴一个合集或视频链接开始。'));
      return;
    }
    sourcesBox.replaceChildren(...draftSources.map(sourceRow));
  }

  function paintChoice() {
    choiceBox.hidden = !pending;
    if (!pending) {
      choiceBox.replaceChildren();
      return;
    }
    choiceBox.replaceChildren(
      h('span', { class: 'ht-choice-text' },
        `这个视频属于合集「${pending.collection.name}」，共 ${pending.collection.total || '?'} 集。`),
      h('div', { class: 'ht-choice-acts' },
        h('button', {
          type: 'button', class: 'ghost small',
          onclick: () => addSource(pending!.collection, '合集已加入主题'),
        }, '添加整个合集'),
        h('button', {
          type: 'button', class: 'ghost small',
          onclick: () => addSource(pending!.video, '单集已加入主题'),
        }, '只加这个单集')),
    );
  }

  function openEdit(id: string | null) {
    addRun++;
    addController?.abort();
    addController = null;
    editing = id ?? '';
    const topic = id ? topics.find((item) => item.id === id) : undefined;
    editTitle.textContent = topic ? '编辑主题' : '新建主题';
    nameIn.value = topic?.name ?? '';
    draftSources = (topic?.sources ?? []).map((source) => ({ ...source }));
    pending = null;
    addIn.value = '';
    edit.hidden = false;
    paintTopics();
    paintSources();
    paintChoice();
    addBtn.disabled = false;
    say(topic ? `正在编辑「${topic.name}」` : '新建主题：填写名称，再添加合集或视频');
    nameIn.focus({ preventScroll: true });
    edit.scrollIntoView({ block: 'nearest' });
  }

  function closeEdit() {
    addRun++;
    addController?.abort();
    addController = null;
    const root = edit.getRootNode() as Document | ShadowRoot;
    const hadFocus = edit.contains(root.activeElement);
    editing = null;
    pending = null;
    edit.hidden = true;
    paintTopics();
    if (hadFocus) newBtn.focus({ preventScroll: true });
  }

  async function persist(next: HomeTopic[], message: string): Promise<boolean> {
    if (busy) return false;
    busy = true;
    saveBtn.disabled = true;
    newBtn.disabled = true;
    try {
      await save({ homeTopics: next });
      topics = next;
      paintTopics();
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

  function addSource(source: HomeTopicSource, message: string) {
    if (draftSources.length >= HOME_TOPIC_SOURCES_LIMIT) {
      say(`每个主题最多 ${HOME_TOPIC_SOURCES_LIMIT} 个来源`, 'error');
      return;
    }
    if (draftSources.some((item) => sourceKey(item) === sourceKey(source))) {
      say('这个来源已经在主题里了', 'error');
      return;
    }
    draftSources.push(source);
    pending = null;
    paintSources();
    paintChoice();
    addIn.value = '';
    addIn.focus({ preventScroll: true });
    say(`${message}：${source.name}`, 'ok');
  }

  async function resolveAdd() {
    const raw = addIn.value.trim();
    if (!raw) {
      say('先粘贴合集、系列或视频链接', 'error');
      addIn.focus({ preventScroll: true });
      return;
    }
    const run = ++addRun;
    addController?.abort();
    const ac = new AbortController();
    addController = ac;
    addBtn.disabled = true;
    pending = null;
    paintChoice();
    say('正在解析链接…');
    try {
      const result = await resolveTopicInput(raw, ac.signal);
      if (run !== addRun) return;
      if (result.type === 'video-in-collection') {
        pending = { collection: result.collection, video: result.source };
        paintChoice();
        say('这个视频属于一个合集，选择添加整个合集还是只加单集', 'ok');
        return;
      }
      addSource(result.source, '来源已加入主题');
    } catch (error) {
      if (run !== addRun || ac.signal.aborted) return;
      say((error as Error)?.message || '链接解析失败，请检查后重试', 'error');
    } finally {
      if (run === addRun) {
        addBtn.disabled = false;
        addController = null;
      }
    }
  }

  async function commitEdit() {
    if (busy) return;
    const name = nameIn.value.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);
    if (!name) {
      say('请先填写主题名称', 'error');
      nameIn.focus({ preventScroll: true });
      return;
    }
    if (!draftSources.length) {
      say('至少添加一个合集、系列或单集', 'error');
      addIn.focus({ preventScroll: true });
      return;
    }
    const topic: HomeTopic = {
      id: editing ? editing : newHomeTopicId(),
      name,
      sources: draftSources.map((source) => ({ ...source })),
    };
    const next = editing && topics.some((item) => item.id === editing)
      ? topics.map((item) => (item.id === editing ? topic : item))
      : [...topics, topic];
    if (await persist(next, editing ? '主题已保存' : '主题已创建')) closeEdit();
  }

  async function removeTopic(id: string) {
    const next = topics.filter((item) => item.id !== id);
    if (await persist(next, '主题已删除') && editing === id) closeEdit();
  }

  async function moveTopic(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= topics.length) return;
    const next = [...topics];
    [next[index], next[target]] = [next[target], next[index]];
    await persist(next, '主题顺序已保存');
  }

  function moveSource(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= draftSources.length) return;
    [draftSources[index], draftSources[target]] = [draftSources[target], draftSources[index]];
    paintSources();
    say('来源顺序已调整，保存后生效');
  }

  function removeSource(index: number) {
    draftSources.splice(index, 1);
    paintSources();
    say('来源已移除，保存后生效');
  }

  newBtn.addEventListener('click', () => {
    if (topics.length >= HOME_TOPIC_LIMIT) {
      say(`最多创建 ${HOME_TOPIC_LIMIT} 个主题`, 'error');
      return;
    }
    openEdit('');
  });
  addBtn.addEventListener('click', () => void resolveAdd());
  addIn.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void resolveAdd();
  });
  saveBtn.addEventListener('click', () => void commitEdit());
  cancelBtn.addEventListener('click', closeEdit);
  nameIn.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    void commitEdit();
  });
  edit.addEventListener('keydown', (event) => {
    if (!(event instanceof KeyboardEvent) || event.key !== 'Escape' || event.isComposing) return;
    event.stopPropagation();
    if (pending) {
      pending = null;
      paintChoice();
      return;
    }
    if (addIn.value) {
      addIn.value = '';
      return;
    }
    closeEdit();
  });

  paintTopics();
  paintSources();
  paintChoice();

  return {
    el,
    sync(s) {
      topics = s.homeTopics;
      paintTopics();
      if (editing === null) {
        draftSources = [];
        paintSources();
      }
    },
  };
}
