/**
 * 映间后台 service worker：只做一件事——足迹计时。
 * 各标签页在活跃时发心跳（一段时间区间），这里串行地读-改-写 chrome.storage.local，
 * 多标签页同时打开也不会互相覆盖或重复累计（v0.30 及更早是各页面自己读改写，会丢数据）。
 */
import { decimalId, positiveId, readJson } from '../shared/json';
import { APP, FEED_BASE, appSign, toAppItem, type AppAuth, type AppItem, type AppMessage } from '../shared/app-feed';
import { appAuthState, readAppAuth, rememberAppAuth, revokeAppAuth, saveAppAuth } from './app-auth';
import type { FpMessage } from '../shared/activity';
import { handleFootprint } from './footprint';
import { clearSearchHistory, handleHistory, protectAuthStorage, trustedSender } from './privacy';
import { SEARCH_HISTORY_KEY, type HistoryMessage } from '../shared/privacy';
import { recordVersionInstall } from './updates';
import { claimReminder, initReminder, runCheck, syncSchedule, UPDATE_ALARM } from './update-reminder';
import { isReleaseUrl } from '../shared/update-reminder';
import { handleWeatherLocation } from './weather-location';
import type { WeatherLocationMessage } from '../shared/weather-location';
import { onSettingsChange, writeSettings, type SettingsWrite } from '../shared/settings';
import { handleAi, type AiMessage } from './ai';

let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };
const authReady = protectAuthStorage();
void authReady.catch(() => {});
onSettingsChange((next, previous) => {
  if (!next.searchHistory) {
    void serial(() => previous.searchHistory ? clearSearchHistory() : chrome.storage.local.remove(SEARCH_HISTORY_KEY)).catch(() => {});
  }
  // 更新周期变了就重新排期；刚打开周期时顺便查一次，不用等第一个闹钟
  if (previous.updateInterval !== next.updateInterval || previous.privacyExternal !== next.privacyExternal || previous.enabled !== next.enabled) {
    void serial(async () => { await syncSchedule(); if (next.updateInterval) await runCheck(); }).catch(() => {});
  }
});

/* ---------- 定时检查更新并提醒（v0.61） ---------- */
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== UPDATE_ALARM) return;
  void serial(() => runCheck()).catch(() => {});
});
void serial(initReminder).catch(() => {});

async function handle(m: FpMessage): Promise<unknown> {
  return handleFootprint(m);
}

/* ---------- App 推荐流（v0.48 实验） ---------- */
async function auth(): Promise<AppAuth | null> {
  await authReady;
  return readAppAuth();
}
async function getJ(url: string): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  // App video cards may carry the archive ID only in param.
  return readJson(r, ['param']);
}

async function handleApp(m: AppMessage): Promise<unknown> {
  await authReady;
  if (m.op === 'state') return appAuthState();
  if (m.op === 'revoke') { await revokeAppAuth(); return { ok: true }; }
  if (m.op === 'remember') {
    if (typeof m.enabled !== 'boolean') return { ok: false, error: '授权选项无效' };
    await rememberAppAuth(m.enabled);
    return { ok: true };
  }
  if (m.op === 'save') {
    const key = m.key;
    if (typeof key !== 'string' || !/^[0-9a-zA-Z_-]{16,128}$/.test(key) || !positiveId(m.mid) || !Number.isFinite(m.expiresIn) || m.expiresIn <= 0 || m.expiresIn > 366 * 86400) return { ok: false, error: '授权数据无效' };
    const a: AppAuth = { key, mid: m.mid, exp: Math.floor(Date.now() / 1000) + Math.floor(m.expiresIn) };
    await saveAppAuth(a);
    return { ok: true };
  }
  if (m.op === 'feed') {
    const idx = decimalId(m.idx);
    if (idx === undefined) return { ok: false, error: '推荐参数无效' };
    const a = await auth();
    const q: Record<string, string | number> = { ...FEED_BASE, idx, pull: idx === '0' ? 1 : 0, flush: 0, column: 4, fnval: 272 };
    if (a) q.access_key = a.key;
    const d = await getJ(`${APP.feed}?${appSign(q)}`);
    if (d.code === -101 || d.code === 62011) { if (a) await revokeAppAuth(a.key); return { ok: false, error: '授权已失效，请在设置里重新扫码', expired: true }; }
    if (d.code !== 0) return { ok: false, error: d.message || `code ${d.code}` };
    const raw = (d.data?.items ?? []) as unknown[];
    const items = raw.map(toAppItem).filter((x): x is AppItem => !!x);
    const last = raw.length ? positiveId((raw[raw.length - 1] as { idx?: unknown })?.idx) ?? 0 : 0;
    return { ok: true, items, next: last, personal: !!a };
  }
  if (m.op === 'dislike') {
    if (!positiveId(m.aid) || decimalId(m.mid) === undefined || ![1, 4].includes(m.reason) || (m.cancel !== undefined && typeof m.cancel !== 'boolean')) return { ok: false, error: '反馈参数无效' };
    const a = await auth();
    if (!a) return { ok: false, error: '未授权' };
    const d = await getJ(`${m.cancel ? APP.undislike : APP.dislike}?${appSign({ ...FEED_BASE, access_key: a.key, goto: 'av', id: m.aid, mid: m.mid, reason_id: m.reason })}`);
    if (d.code === -101 || d.code === 62011) await revokeAppAuth(a.key);
    return { ok: d.code === 0, error: d.message };
  }
  return { ok: false };
}

type OpenVideoTabMessage = { margin: 'open-video-tab'; bvid: string };

chrome.runtime.onMessage.addListener((m: FpMessage | AppMessage | HistoryMessage | WeatherLocationMessage | OpenVideoTabMessage | SettingsWrite | AiMessage | { margin: 'claim-update-reminder' } | { margin: 'open-release-check' } | { margin: 'open-release-page'; url?: unknown } | { margin: 'open-wallpaper-manager' }, sender, reply) => {
  if (!m || !['app', 'fp', 'privacy', 'weather-location', 'settings', 'ai', 'claim-update-reminder', 'open-video-tab', 'open-release-check', 'open-release-page', 'open-wallpaper-manager'].includes(m.margin)) return;
  if (!trustedSender(sender, chrome.runtime.id)) { reply({ ok: false, error: '消息来源无效' }); return; }
  if (m.margin === 'settings') {
    writeSettings(m).then(settings => reply({ settings }), () => reply({ ok: false }));
    return true;
  }
  if (m.margin === 'ai') {
    handleAi(m).then(reply, (error) => reply({ ok: false, error: String(error) }));
    return true;
  }
  if (m.margin === 'claim-update-reminder') { serial(claimReminder).then(reply, () => reply(null)); return true; }
  if (m.margin === 'open-release-page') {
    // 只放行官方仓库的发布页
    if (!isReleaseUrl(m.url)) { reply({ ok: false }); return true; }
    chrome.tabs.create({ url: m.url })
      .then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (m.margin === 'open-release-check') {
    chrome.tabs.create({ url: chrome.runtime.getURL('popup.html#release-check') })
      .then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (m.margin === 'open-wallpaper-manager') {
    const url = chrome.runtime.getURL('wallpaper.html');
    chrome.tabs.create({ url })
      .then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (m.margin === 'open-video-tab') {
    if (!sender.tab || typeof m.bvid !== 'string' || !/^BV[0-9A-Za-z]{10}$/.test(m.bvid)) {
      reply({ ok: false });
      return;
    }
    chrome.tabs.create({
      url: `https://www.bilibili.com/video/${m.bvid}`,
      windowId: sender.tab.windowId,
      active: false,
    }).then(() => reply({ ok: true }), () => reply({ ok: false }));
    return true;
  }
  if (m.margin === 'weather-location') { serial(() => handleWeatherLocation(m)).then(reply, () => reply({ ok: false, error: '天气位置保存失败' })); return true; }
  if (m.margin === 'privacy') { serial(() => handleHistory(m)).then(reply, () => reply({ ok: false, entries: [] })); return true; }
  if (m && m.margin === 'app') {
    const run = m.op === 'save' || m.op === 'revoke' || m.op === 'remember' ? serial(() => handleApp(m)) : handleApp(m);
    run.then(reply, () => reply({ ok: false, error: '推荐请求失败，请稍后重试' }));
    return true;
  }
  if (!m || m.margin !== 'fp') return;
  serial(() => handle(m)).then(reply, (e) => reply({ ok: false, error: String(e) }));
  return true;
});

chrome.runtime.onInstalled.addListener(details => {
  void serial(() => recordVersionInstall(details.reason, details.previousVersion)).catch(() => {});
  // v0.30 及更早的页面级节流戳，已不再使用
  chrome.storage.local.remove('margin:activity-tick').catch(() => {});
});
