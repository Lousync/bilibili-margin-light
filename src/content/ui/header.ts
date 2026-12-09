import { every } from '../sched';
import { loadSettings, onSettingsChange, type Settings } from '../../shared/settings';
import { account } from '../api/account';
import { h, icon, ICONS, setMarkup } from '../dom';
import { HEADER_ICONS } from './header-icons';
import { createExpandableTabs, type TabItem, type TabSpec } from './expandable-tabs';
import { createUserMenu } from './user-menu';
import { createSunMoon, type SunMoon } from './sun-moon';
import { attachTooltips } from './tooltip';
import { BILI_TIGHT } from './intro/logo';
import { liveTv } from './tv-eyes';
import { attachHoverList, POPS, type PopHandle } from './dyn-pop';
import { createSettingsButton } from './settings-btn';
import type { FilterRuntime } from '../filter-runtime';
import { openBili } from '../navigation';
import { acceptTextDrop } from './text-drop';
import { hotSearch } from '../api/search';
import { onUiMotionChange, uiReducedMotion } from '../motion';
import { commandKeys } from './command-shortcut';

/** 顶栏左上角的小电视：开场动画结束时图标就飞落到这里 */
function tv(): HTMLElement { const s = h('span', { class: 'tv', 'aria-hidden': 'true' }); setMarkup(s, BILI_TIGHT); liveTv(s); return s; }

export interface Header {
  el: HTMLElement;
  sunMoon: SunMoon;
  /** 顶栏的玻璃外壳，不含内部滑块或普通命令按钮。 */
  glass: HTMLElement[];
  thumb: HTMLElement;
  /** 消息提醒开关（v0.47）：保留接口供 shell/watch/app 调用；顶栏已无消息/动态入口，不再轮询角标 */
  setMsgRemind(on: boolean): void;
}

/** B 站原版顶栏保留的入口：历史、创作中心 */
export const SITE_LINKS: TabSpec[] = [
  { title: '历史', icon: ICONS.history, href: 'https://www.bilibili.com/history' },
  { title: '创作中心', icon: ICONS.creator, href: 'https://member.bilibili.com/platform/home' },
];

type OpenSearch = (q: string, origin?: HTMLElement) => void;
export const SEARCH_COMMAND_ENTRY = '搜索页命令按钮';
export const COURSE_ENTRY: TabSpec = { title: '课程', icon: ICONS.book, href: 'https://mall.bilibili.com/lesson/list' };

function searchField(onSearch?: OpenSearch): HTMLFormElement {
  let searchStyle: Settings['searchStyle'] = 'classic';
  let hideHot = false;

  const input = h('input', { type: 'search', placeholder: '搜索视频、UP 主', autocomplete: 'off', 'aria-label': '搜索' }) as HTMLInputElement;
  const search = h('form', {
    class: 'search', role: 'search',
    onsubmit: (e: Event) => {
      e.preventDefault();
      const q = input.value.trim();
      if (q) openBili(`https://search.bilibili.com/all?keyword=${encodeURIComponent(q)}`);
    },
  }, icon(ICONS.search), input, h('kbd', {}, '/'));
  if (onSearch) {
    // 顶栏搜索框只做入口：点一下、或开始打字，就交给命令面板
    input.readOnly = true;
    const openP = () => { const q = input.value; input.value = ''; input.blur(); onSearch(q, searchStyle === 'new' ? search : undefined); };
    search.addEventListener('pointerdown', (e) => { e.preventDefault(); openP(); });
    input.addEventListener('focus', openP);
    const words = h('span', { class: 'search-ph-ws' });
    const placeholder = h('span', { class: 'search-ph', 'aria-hidden': 'true' }, words);
    let names: string[] = [], index = 0;
    let loadingHot = false;
    let stopRotation: (() => void) | undefined;
    const paint = () => {
      const previous = words.querySelector('.search-ph-w:not(.out)');
      const next = h('span', { class: `search-ph-w${previous && !uiReducedMotion() ? ' in' : ''}` }, names[index]);
      words.append(next);
      if (previous) {
        previous.classList.add('out');
        if (uiReducedMotion()) previous.remove();
        else setTimeout(() => previous.remove(), 420);
      }
    };
    const startRotation = () => {
      stopRotation?.();
      stopRotation = undefined;
      if (hideHot || searchStyle !== 'new' || uiReducedMotion() || !names.length) return;
      stopRotation = every(3200, () => {
        if (!search.isConnected) { stopRotation?.(); return; }
        const rect = search.getBoundingClientRect();
        if (input.value || rect.bottom <= 0 || rect.top >= innerHeight || getComputedStyle(search).opacity === '0') return;
        index = (index + 1) % names.length;
        paint();
      });
    };
    const syncSearch = () => {
      const hot = !hideHot && searchStyle === 'new' && names.length > 0;
      search.classList.toggle('has-hot', hot);
      if (hot) search.append(placeholder); else placeholder.remove();
      startRotation();
    };
    onUiMotionChange(startRotation);
    const applySearchSettings = (s: Settings) => {
      searchStyle = s.searchStyle;
      hideHot = s.hideHotSearch;
      if (hideHot) {
        names = [];
        index = 0;
        words.replaceChildren();
      }
      syncSearch();
      if (hideHot || searchStyle !== 'new' || loadingHot || names.length) return;
      loadingHot = true;
      void hotSearch().then(list => {
        if (hideHot) return;
        names = list.slice(0, 10).map(item => item.name);
        if (names.length) paint();
        syncSearch();
      }).catch(() => {}).finally(() => { loadingHot = false; });
    };
    loadSettings().then(applySearchSettings).catch(() => {});
    onSettingsChange((n, p) => {
      if (n.searchStyle !== p.searchStyle || n.hideHotSearch !== p.hideHotSearch) applySearchSettings(n);
    });
  }

  acceptTextDrop(search, (text) => {
    if (onSearch) { onSearch(text, searchStyle === 'new' ? search : undefined); return; }
    input.value = text;
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

  search.dataset.tip = '搜索';
  if (!onSearch) addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const typing = e.composedPath().some((n) => n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement || (n instanceof HTMLElement && n.isContentEditable));
    if (!typing) { e.preventDefault(); input.focus(); }
  });
  return search;
}

function commandButton(open: OpenSearch) {
  const key = h('kbd', { 'aria-hidden': 'true' });
  const el = h('button', { class: 'top-command', type: 'button', 'aria-label': '打开命令面板', 'aria-haspopup': 'dialog', 'aria-controls': 'margin-command-dialog', 'data-tip': '打开命令面板', onclick: () => open('') }, '命令', key);
  acceptTextDrop(el, text => open(text));
  return el;
}

/** 常规页面保留搜索胶囊；搜索结果页保留站点原生输入，只挂载一个次级命令按钮。 */
export function createHeader(o: { tabs: TabItem[]; onTheme: () => void; onSearch?: OpenSearch; commandOnly?: boolean; onSettings?: () => void; msgRemind?: () => boolean; filter?: FilterRuntime }): Header {
  const user = h('a', { class: 'user', href: 'https://passport.bilibili.com/login', target: '_blank', rel: 'noopener' }, '登录');
  const userSlot = h('div', { class: 'um-wrap' }, user);
  const upload = h('a', { class: 'upload', title: '投稿', 'aria-label': '投稿', href: 'https://member.bilibili.com/platform/upload/video/frame', target: '_blank', rel: 'noopener' }, icon(ICONS.upload), h('span', {}, '投稿'));
  const command = o.commandOnly && o.onSearch ? commandButton(o.onSearch) : null;
  const search = command ?? searchField(o.onSearch);
  const syncShortcut = (enabled: boolean) => {
    search.dataset.kbd = commandKeys(enabled && !!o.onSearch).join(' ');
    if (command) {
      command.querySelector('kbd')!.textContent = search.dataset.kbd;
      command.setAttribute('aria-keyshortcuts', enabled ? 'Control+K Meta+K /' : '/');
    }
  };
  syncShortcut(true);

  const tabsNav = createExpandableTabs(o.tabs.map(tab => tab === 'separator' ? tab : { ...tab, icon: HEADER_ICONS[tab.title] ?? tab.icon }));
  const course = tabsNav.buttons.find(b => b.getAttribute('aria-label') === COURSE_ENTRY.title);
  if (course) course.hidden = true;
  // 已挂载入口中配置了 POPS 的（当前只剩历史）：停留 1.5 秒弹出悬停列表
  const popHandles: PopHandle[] = [];
  for (const b of tabsNav.buttons) {
    const label = b.getAttribute('aria-label') ?? '';
    const mk = POPS[label];
    if (!mk) continue;
    popHandles.push(attachHoverList(b, mk({}), o.filter));
  }
  // 默认保留旧版顺序；自定义排序包含个人入口时，各项按同一序列排列。
  const applyPrefs = (st: Settings) => {
    tabsNav.el.classList.toggle('et-labels', st.headLabels);
    upload.hidden = st.headHide.includes('投稿');
    if (command) command.hidden = st.headHide.includes(SEARCH_COMMAND_ENTRY);
    const siteIdx = new Map(SITE_LINKS.map((l, i) => [l.title, i]));
    const titles = tabsNav.buttons.map((b) => b.querySelector('span')?.textContent ?? '');
    const personal = st.headOrder.some((t) => titles.includes(t) && !siteIdx.has(t));
    const available = personal ? titles : SITE_LINKS.map((l) => l.title);
    const order = [...st.headOrder.filter((t) => available.includes(t)),...available.filter((t) => !st.headOrder.includes(t))];
    for (const b of tabsNav.buttons) {
      const t = b.querySelector('span')?.textContent ?? '';
      b.hidden = b === course ? !st.courseEnabled : t !== '设置' && st.headHide.includes(t);
      b.style.order = personal || siteIdx.has(t) ? String(order.indexOf(t)) : '30';
    }
    tabsNav.el.querySelectorAll<HTMLElement>('.et-sep').forEach((x) => { x.style.order = '20'; x.hidden = personal || tabsNav.buttons.every((b) => b.hidden || !siteIdx.has(b.querySelector('span')?.textContent ?? '')); });
    tabsNav.thumb.style.order = '-1';
    if (tabsNav.thumb.hasAttribute('data-on')) tabsNav.place();
  };
  loadSettings().then(st => { applyPrefs(st); syncShortcut(st.cmdK); tabsNav.setHover(st.headHover); }).catch(() => {});
  onSettingsChange((n, p) => {
    if (n.headHover !== p.headHover) tabsNav.setHover(n.headHover);
    if (n.cmdK !== p.cmdK) syncShortcut(n.cmdK);
    if (n.courseEnabled !== p.courseEnabled || n.headLabels !== p.headLabels || n.headHide.join() !== p.headHide.join() || n.headOrder.join() !== p.headOrder.join()) applyPrefs(n);
  });
  // 屏蔽词/隐藏广告变化后，悬停列表的 60 秒缓存要失效
  o.filter?.onChange(() => popHandles.forEach((p) => p.invalidate()));
  const sunMoon = createSunMoon(o.onTheme);
  const settingsBtn = o.onSettings ? createSettingsButton(o.onSettings) : null;
  const el = h('header', { class: 'top' },
    h('a', { class: 'brand', href: 'https://www.bilibili.com/', title: '首页', 'aria-label': '首页' }, tv()),
    search,
    h('div', { class: 'acts' }, tabsNav.el, sunMoon.el, settingsBtn, upload, userSlot),
  );

  account().then((a) => {
    if (!a) return;
    userSlot.replaceWith(createUserMenu(a));
  }).catch(() => {});

  // 顶栏已无消息/动态入口和角标；保留空实现以兼容 shell/watch/app 的调用。
  const setMsgRemind = (_on: boolean) => {};

  if (!user.classList.contains('in')) user.dataset.tip = '登录 B 站';
  attachTooltips(el);
  return { el, sunMoon, glass: [...(command ? [] : [search]), tabsNav.el, sunMoon.glass, ...(settingsBtn ? [settingsBtn] : [])], thumb: tabsNav.thumb, setMsgRemind };
}
