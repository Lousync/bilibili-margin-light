// 映间 MARGIN · 播放页默认关闭弹幕
// 页面主环境、document_start 注入：每打开一个新视频只关一次弹幕。
// 同一视频内用户手动重新打开后不再强制关闭（按 URL 代次去重）。

(() => {
  'use strict';

  const offByQuery = new URLSearchParams(location.search).get('margin') === 'off';
  let offByStorage = false;
  try {
    offByStorage = !!sessionStorage.getItem('margin:off');
  } catch { /* 隐私模式 */ }
  if (offByQuery || offByStorage) return;

  const BOOT_CLASS = 'margin-dm-boot';
  const root = document.documentElement;
  // 启动期先藏住原生弹幕层（规则在 global.css），关掉后再放出来，避免闪一下弹幕。
  root.classList.add(BOOT_CLASS);

  interface DanmakuApi {
    close(): void;
    isOpen?(): boolean;
    isDisabled?(): boolean;
  }
  interface PlayerLike {
    danmaku?: DanmakuApi;
  }

  const getDanmaku = (): DanmakuApi | null => {
    try {
      const dm = (window as Window & { player?: PlayerLike }).player?.danmaku;
      return dm && typeof dm.close === 'function' ? dm : null;
    } catch {
      return null;
    }
  };

  const videoKey = (): string => location.pathname + location.search;

  let bootDone = false;
  const endBoot = (): void => {
    if (bootDone) return;
    bootDone = true;
    root.classList.remove(BOOT_CLASS);
  };

  // 代次只随「新视频」的 URL 变化递增；URL 未变时的 loadedmetadata（切清晰度等）不会重新关弹幕。
  let gen = 0;
  let genKey = '';
  const generation = (): number => {
    const key = videoKey();
    if (key !== genKey) {
      genKey = key;
      gen += 1;
    }
    return gen;
  };
  generation();

  let handledGen = 0;
  let tickedGen = 0;
  let genSince = Date.now();
  let deadline = genSince + 30000;
  let aborted = false;
  let timer = 0;
  const bootDeadline = Date.now() + 30000;

  const abort = (): void => {
    aborted = true;
    endBoot();
    window.clearInterval(timer);
  };

  /** 播放器 API 不可用时的兜底：原生开关只点一次；已经关闭就只收掉启动遮罩。 */
  const clickFallback = (): boolean => {
    const input = document.querySelector<HTMLInputElement>('.bui-danmaku-switch-input');
    if (!input) return false;
    if (input.checked) {
      try { input.click(); } catch { /* 忽略 */ }
    }
    return true;
  };

  const tick = (): void => {
    if (aborted) return;
    // 启动遮罩的硬上限：即使页面一直停在 loading 也必须撤掉，避免永久隐藏弹幕层。
    if (!bootDone && Date.now() >= bootDeadline) endBoot();
    // content.js 可能在 document_start 先消费掉 sessionStorage 的 margin:off 标记，
    // 它在「本次回到原版」时会挂出 #margin-back；等 DOM 就绪后用它兜底识别原版模式。
    if (document.readyState === 'loading') return;
    if (document.getElementById('margin-back')) {
      abort();
      return;
    }

    const current = generation();

    // 新视频：重置这一代的等待窗口。
    if (current !== tickedGen) {
      tickedGen = current;
      genSince = Date.now();
      deadline = genSince + 30000;
    }
    if (current === handledGen) return;

    const dm = getDanmaku();
    if (dm) {
      let closed = true;
      try { dm.close(); } catch { closed = false; }
      // 个别播放器版本 close() 会先于配置生效：仍显示时留到下一轮再关，最多等 30 秒。
      if (closed && typeof dm.isOpen === 'function') {
        try { closed = dm.isOpen() === false; } catch { closed = true; }
      }
      if (closed) {
        handledGen = current;
        endBoot();
      }
      return;
    }

    // 给播放器初始化留一点时间；之后原生开关在且开着就点一次。
    if (Date.now() - genSince >= 1000 && clickFallback()) {
      handledGen = current;
      endBoot();
      return;
    }

    // 最多等 30 秒；等不到播放器就撤掉启动遮罩，避免弹幕层一直不可见。
    if (Date.now() >= deadline) {
      handledGen = current;
      endBoot();
    }
  };

  timer = window.setInterval(tick, 200);

  // 分P / 合集 / SPA 换视频时 loadedmetadata 会重新触发；同代次内是空操作。
  document.addEventListener('loadedmetadata', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLVideoElement)) return;
    if (!target.closest('.bpx-player-container, #bilibili-player')) return;
    tick();
  }, true);
})();
