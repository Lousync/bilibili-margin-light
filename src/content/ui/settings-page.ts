import { h, icon, ICONS } from '../dom';
import type { Sheet } from './sheet';
import { uiReducedMotion } from '../motion';
import { containModalFocus } from './modal-focus';

export interface SettingsSection {
  id: string;
  title: string;
  el: HTMLElement;
  btn: HTMLButtonElement;
}

export interface SettingsPage extends Sheet {
  section(id: string, title: string, lead: string | null, ...kids: (Node | null | false)[]): void;
  refresh(): void;
  focusFilter(): void;
  /** 打开设置并切到指定分类；anchor 是分类内的 CSS 选择器，会滚动到该块。 */
  openSection(id: string, anchor?: string): void;
}

export function setSettingsDrawerOpen(drawer: HTMLElement, open: boolean) {
  drawer.toggleAttribute('data-open', open);
  drawer.querySelector('.sd-head')!.setAttribute('aria-expanded', String(open));
  drawer.querySelector<HTMLElement>('.sd-in')!.inert = !open;
}

/** 整页设置：顶栏搜索 + 左侧分组标签，一次只显示一个面板。保留 Sheet 的 el/body/open/close 接口，外壳无需改动 */
export function createSettingsPage(opts: { title: string; eyebrow: string; onOpen?: () => void }): SettingsPage {
  const search = h('input', {
    type: 'search', placeholder: '搜索设置…', 'aria-label': '搜索设置', autocomplete: 'off', spellcheck: 'false',
  }) as HTMLInputElement;
  const searchBox = h('label', { class: 'stg-search' }, icon(ICONS.search), search, h('kbd', {}, 'Esc'));
  const countBadge = h('span', { class: 'stg-mod-count', hidden: true });
  const modifiedBtn = h('button', { type: 'button', class: 'stg-mod-filter', 'aria-pressed': 'false' }, '仅显示已更改', countBadge);
  const closeBtn = h('button', { class: 'sheet-x', title: '关闭', 'aria-label': '关闭' }, icon(ICONS.close));
  const nav = h('nav', { class: 'stg-nav', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': '设置分组' });
  const indicator = h('span', { class: 'stg-indicator', 'aria-hidden': 'true' });
  nav.append(indicator);
  const main = h('div', { class: 'stg-main' });
  const body = h('div', { class: 'sheet-body stg-body' }, nav, main);
  const panel = h('aside', {
    class: 'sheet stg', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title, tabindex: -1,
  },
  h('header', { class: 'sheet-head stg-head' },
    h('div', { class: 'stg-title' },
      h('div', { class: 'eyebrow' }, h('span', { class: 'en' }, opts.eyebrow)),
      h('h2', {}, opts.title)),
    searchBox, modifiedBtn, closeBtn),
  body);
  const scrim = h('div', { class: 'scrim' });
  const el = h('div', { class: 'sheet-layer stg-layer', 'data-open': 'false' }, scrim, panel);
  // 关着的时候整层 inert：里面的控件不进 Tab 顺序、读屏也跳过
  el.inert = true;

  const sections: SettingsSection[] = [];
  const drawerStates = new Map<HTMLElement, boolean>();
  let modifiedOnly = false;
  let active = '';
  let preSearch = '';
  let indicatorAnimation: Animation | null = null;
  let indicatorFrame = 0, animateIndicator = false;
  const placeIndicator = () => {
    indicatorFrame = 0;
    const animate = animateIndicator;
    animateIndicator = false;
    if (el.dataset.open !== 'true') return;
    const button = sections.find(s => s.id === active)?.btn;
    if (!button || !button.isConnected || !button.offsetWidth) return;
    const previous = indicator.getBoundingClientRect();
    const box = button.getBoundingClientRect(), parent = nav.getBoundingClientRect();
    Object.assign(indicator.style, { left: `${box.left - parent.left + nav.scrollLeft}px`, top: `${box.top - parent.top + nav.scrollTop}px`, width: `${box.width}px`, height: `${box.height}px` });
    indicatorAnimation?.cancel();
    if (animate && previous.width && !uiReducedMotion()) indicatorAnimation = indicator.animate([
      { transform: `translate(${previous.left - box.left}px,${previous.top - box.top}px) scale(${previous.width / box.width},${previous.height / box.height})` },
      { transform: 'none' },
    ], { duration: 180, easing: 'cubic-bezier(.22,1,.36,1)' });
  };
  const alignIndicator = (animate = false) => {
    animateIndicator ||= animate;
    if (!indicatorFrame) indicatorFrame = requestAnimationFrame(placeIndicator);
  };
  const navObserver = new ResizeObserver(() => {
    nav.setAttribute('aria-orientation', getComputedStyle(nav).flexDirection === 'row' ? 'horizontal' : 'vertical');
    alignIndicator();
  });
  navObserver.observe(nav);

  const activate = (id: string, focus = false) => {
    const target = sections.find((s) => s.id === id) ?? sections[0];
    if (!target) return;
    if (active !== target.id) {
      const previous = sections.find(s => s.id === active);
      if (previous) {
        previous.el.hidden = true;
        previous.btn.setAttribute('aria-selected', 'false');
        previous.btn.tabIndex = -1;
        previous.btn.removeAttribute('aria-current');
      }
      target.el.hidden = false;
      target.btn.setAttribute('aria-selected', 'true');
      target.btn.tabIndex = 0;
      target.btn.setAttribute('aria-current', '');
      active = target.id;
    }
    if (focus) target.btn.focus({ preventScroll: true });
    if (el.dataset.open === 'true' && nav.scrollWidth > nav.clientWidth) {
      const box = target.btn.getBoundingClientRect(), parent = nav.getBoundingClientRect();
      if (box.left < parent.left + 12) nav.scrollLeft -= parent.left + 12 - box.left;
      else if (box.right > parent.right - 12) nav.scrollLeft += box.right - (parent.right - 12);
    }
    alignIndicator(true);
  };
  const show = (id: string, focus = false) => {
    const changed = id !== active;
    activate(id, focus);
    if (changed) body.scrollTop = 0;
  };

  const section = (id: string, title: string, lead: string | null, ...kids: (Node | null | false)[]) => {
    const empty = h('p', { class: 'stg-empty', hidden: true }, '这个分类里没有匹配的设置');
    const sec = h('section', {
      class: 'stg-sec', id: `stg-${id}`, 'data-sec': id,
      role: 'tabpanel', 'aria-labelledby': `stg-tab-${id}`, hidden: true,
    },
    h('div', { class: 'stg-sec-h' },
      h('h3', {}, title),
      lead ? h('p', {}, lead) : null),
    empty,
    ...(kids.filter(Boolean) as Node[]));
    const btn = h('button', {
      type: 'button', id: `stg-tab-${id}`, role: 'tab', 'aria-controls': `stg-${id}`,
      'aria-selected': 'false', tabindex: -1,
    }, icon(({ overview: ICONS.gear, appearance: ICONS.palette, home: ICONS.zone, bar: ICONS.search, playback: ICONS.live, filter: ICONS.block, privacy: ICONS.user, ai: ICONS.star, lab: ICONS.command } as Record<string, string>)[id] || ICONS.gear), h('span', {}, title)) as HTMLButtonElement;
    btn.onclick = () => show(id);
    nav.append(btn);
    main.append(sec);
    sections.push({ id, title, el: sec, btn });
    if (!active) activate(id);
  };

  /* 搜索：在全部面板里标出命中项，导航显示命中数并切到第一个有结果的分类；清空后回到原分类 */
  const itemSelector = '.row, .block, .stg-note, .sd-note, .af-row, .sd-in[data-pref]';
  const applyFilter = (navigate = false) => {
    const q = search.value.trim().toLowerCase();
    const filtering = !!q || modifiedOnly;
    const wasFiltering = el.hasAttribute('data-searching');
    if (filtering && !wasFiltering) {
      preSearch = active;
      for (const drawer of main.querySelectorAll<HTMLElement>('.sd')) drawerStates.set(drawer, drawer.hasAttribute('data-open'));
    }
    el.toggleAttribute('data-searching', filtering);
    modifiedBtn.setAttribute('aria-pressed', String(modifiedOnly));
    let total = 0, first = '', firstTitle = '', activeHasHits = false;
    for (const s of sections) {
      const changed = s.el.querySelectorAll('[data-modified="true"]').length;
      total += changed;
      const reset = s.el.querySelector<HTMLButtonElement>('.stg-section-reset');
      if (reset) { reset.hidden = !changed; reset.disabled = !changed; }
      if (!filtering && !wasFiltering) continue;

      let count = 0, hasHits = false;
      for (const item of s.el.querySelectorAll<HTMLElement>(itemSelector)) {
        item.hidden = modifiedOnly && item.dataset.modified !== 'true';
        if (q && !item.hidden) {
          const drawerTitle = item.closest('.sd')?.querySelector('.sd-t')?.textContent ?? '';
          const label = item.querySelector('.row-label > span')?.textContent ?? drawerTitle;
          // Exclude reset/badge text while retaining the existing option labels and action descriptions.
          const parts = item.children.length
            ? [...item.querySelectorAll(':scope > .row-label > :not(.stg-row-state), :scope > :not(.row-label, .stg-row-state)')].map(n => n.textContent)
            : [item.textContent];
          item.hidden = ![drawerTitle, ...parts].join(' ').toLowerCase().includes(q);
          if (!item.hidden && !firstTitle && label.toLowerCase().includes(q)) firstTitle = s.id;
        }
        if (!item.hidden) {
          hasHits = true;
          if (item.hasAttribute('data-pref')) count++;
        }
      }
      for (const drawer of s.el.querySelectorAll<HTMLElement>('.sd')) {
        const hit = [...drawer.querySelectorAll<HTMLElement>(itemSelector)].some(item => !item.hidden);
        drawer.hidden = filtering && !hit;
        setSettingsDrawerOpen(drawer, !!drawerStates.get(drawer) || (filtering && hit));
      }
      for (const sub of s.el.querySelectorAll<HTMLElement>('.stg-sub')) {
        let any = false;
        for (let n = sub.nextElementSibling; n && !n.classList.contains('stg-sub'); n = n.nextElementSibling) {
          if (n.matches('.row, .block, .sd') && !(n as HTMLElement).hidden) { any = true; break; }
        }
        sub.hidden = filtering && !any;
      }
      s.el.querySelector<HTMLElement>('.stg-empty')!.hidden = !filtering || hasHits;
      s.btn.toggleAttribute('data-empty', filtering && !hasHits);
      if (filtering && count) s.btn.dataset.count = String(count);
      else delete s.btn.dataset.count;
      if (hasHits && !first) first = s.id;
      if (s.id === active) activeHasHits = hasHits;
    }
    countBadge.textContent = String(total);
    countBadge.hidden = total === 0;
    if (filtering) {
      const target = (navigate && firstTitle) || (activeHasHits ? active : first);
      if (target) show(target);
      if (navigate) body.scrollTop = 0;
    } else if (preSearch) {
      show(preSearch);
      preSearch = '';
      drawerStates.clear();
    }
  };
  const clearSearch = () => {
    search.value = '';
    modifiedOnly = false;
    applyFilter();
  };
  modifiedBtn.onclick = () => { modifiedOnly = !modifiedOnly; applyFilter(true); };
  search.addEventListener('input', () => applyFilter(true));
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (search.value || modifiedOnly) clearSearch();
    else api.close();
  });
  nav.addEventListener('keydown', (e) => {
    const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const i = sections.findIndex((s) => s.id === active);
    if (i < 0) return;
    let n = i;
    if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = sections.length - 1;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') n = (i + 1) % sections.length;
    else n = (i - 1 + sections.length) % sections.length;
    e.preventDefault();
    show(sections[n].id, true);
  });

  let releaseFocus: (() => void) | null = null;
  const api: SettingsPage = {
    el, body, section, refresh: () => applyFilter(), focusFilter: () => modifiedBtn.focus({ preventScroll: true }),
    openSection(id, anchor) {
      if (!api.isOpen()) api.open();
      if (search.value || modifiedOnly) clearSearch();
      show(id);
      if (!anchor) return;
      requestAnimationFrame(() => {
        const target = main.querySelector<HTMLElement>(anchor);
        if (!target) return;
        const top = body.scrollTop + target.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;
        body.scrollTo({ top: Math.max(0, top), behavior: uiReducedMotion() ? 'auto' : 'smooth' });
      });
    },
    open() {
      if (api.isOpen()) return;
      el.dataset.open = 'true';
      el.inert = false;
      releaseFocus = containModalFocus(el, panel, () => api.close());
      clearSearch();
      activate(active || sections[0]?.id || '');
      body.scrollTop = 0;
      opts.onOpen?.();
      el.dispatchEvent(new CustomEvent('margin:sheet', { bubbles: true }));
    },
    close() {
      if (!api.isOpen()) return;
      el.dataset.open = 'false';
      el.inert = true;
      cancelAnimationFrame(indicatorFrame); indicatorFrame = 0; animateIndicator = false;
      clearSearch();
      el.dispatchEvent(new CustomEvent('margin:sheet', { bubbles: true }));
      releaseFocus?.(); releaseFocus = null;
    },
    isOpen: () => el.dataset.open === 'true',
  };
  closeBtn.addEventListener('click', () => api.close());
  scrim.addEventListener('click', () => api.close());
  return api;
}
