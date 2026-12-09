/* eslint-disable @typescript-eslint/no-explicit-any */
import { positiveId, readJson, type BiliId } from '../../shared/json';
import { CLASSIC_SOURCES, normalizeClassicSources, type ClassicSource } from '../../shared/settings';
import { account } from './account';
import { mediaVideo } from './fav';
import { getJSON, getWbi, https as toHttps } from './http';
import { parseClock } from '../../shared/parse';
import type { Video } from './feed';

export interface SpaceMedal {
  name: string;
  level: number;
  targetId: BiliId | '';
  color: string;
  colorEnd: string;
  colorBorder: string;
  guardLevel: number;
  lit: boolean;
}

export interface SpaceInfo {
  mid: BiliId; name: string; face: string; sign: string; level: number;
  banner: string; official: string; vip: string; following: number; follower: number;
  likes: number; views: number; isFollowing: boolean; videoCount: number;
  fansMedal?: SpaceMedal | null;
}

function medalHex(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 0xffffff) {
    return `#${Math.round(v).toString(16).padStart(6, '0')}`;
  }
  if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim())) return v.trim();
  return '';
}

/** 解析 B 站空间 acc/info 或 web-interface/card 返回的粉丝勋章；未佩戴或未展示时返回 null。 */
export function parseSpaceMedal(raw: unknown): SpaceMedal | null {
  if (!raw || typeof raw !== 'object') return null;
  const fm = raw as Record<string, unknown>;
  if (fm.show === false || fm.wear === false) return null;
  const m = (fm.medal && typeof fm.medal === 'object' ? fm.medal : null) as Record<string, unknown> | null;
  if (!m) return null;
  const name = String(m.medal_name ?? m.name ?? '').trim();
  const level = Math.floor(Number(m.level) || 0);
  if (!name || level <= 0) return null;
  const base = medalHex(m.medal_color);
  const color = medalHex(m.medal_color_start) || base || '#6889f1';
  const colorEnd = medalHex(m.medal_color_end) || base || color;
  const colorBorder = medalHex(m.medal_color_border) || colorEnd;
  return {
    name,
    level,
    targetId: positiveId(m.target_id) ?? '',
    color,
    colorEnd,
    colorBorder,
    guardLevel: Math.max(0, Math.floor(Number(m.guard_level) || 0)),
    lit: m.light_status !== 0,
  };
}

/** 直播状态独立加载，资料接口回退或统计请求较慢时也能显示开播入口。 */
export async function spaceLive(mid: BiliId): Promise<BiliId | null> {
  const response = await fetch(`https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld?mid=${mid}`, { credentials: 'omit' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { code, data, message } = await readJson(response);
  if (code !== 0) throw new Error(message || `code ${code}`);
  const room = positiveId(data?.roomid);
  return Number(data?.liveStatus) === 1 && room ? room : null;
}

/** 图片地址补全：// 开头、http:、以及 acc/info 老字段 top_photo 那种不带域名的 bfs/space/xxx.png（v0.47：空间头图不显示） */
const https = (u: unknown) => {
  const s = String(u ?? '').trim();
  if (!s) return '';
  if (/^bfs\//.test(s) || /^\/bfs\//.test(s)) return `https://i0.hdslb.com/${s.replace(/^\//, '')}`;
  return toHttps(s);
};

export async function spaceInfo(mid: BiliId, onBasic?: (info: SpaceInfo) => void): Promise<SpaceInfo> {
  const stats = Promise.all([
    getJSON<any>('/x/relation/stat', { vmid: mid }).catch(() => null),
    getJSON<any>('/x/space/upstat', { mid }).catch(() => null),
    getJSON<any>('/x/space/navnum', { mid }).catch(() => null),
  ]);
  const acc0 = await getWbi<any>('/x/space/wbi/acc/info', { mid }).catch((e) => { console.warn('[MARGIN] acc/info', e); return null; });
  // acc/info 被风控（-352 / -403）时退回 web-interface/card：名字、头像、签名、头图都有（v0.47）
  let acc = acc0;
  let card: any = null;
  if (!acc?.name) card = await getJSON<any>('/x/web-interface/card', { mid, photo: 'true' }).catch(() => null);
  if (!acc?.name) {
    const c = card?.card;
    if (!c) throw new Error('资料接口暂时不可用');
    acc = { name: c.name, face: c.face, sign: c.sign, level: c.level_info?.current_level, official: { title: c.Official?.title }, vip: c.vip, fans_medal: c.fans_medal, is_followed: card.following };
  }
  const banner = acc.top_photo_v2?.l_img || acc.top_photo || card?.space?.l_img || card?.space?.s_img;
  const basic: SpaceInfo = {
    mid, name: acc.name, face: https(acc.face), sign: acc.sign ?? '', level: acc.level ?? 0,
    banner: https(banner),
    official: acc.official?.title ?? '', vip: acc.vip?.label?.text ?? '',
    fansMedal: parseSpaceMedal(acc.fans_medal),
    following: 0, follower: 0, likes: 0, views: 0,
    isFollowing: !!acc.is_followed, videoCount: 0,
  };
  // 名字、头像与操作入口不等待粉丝数、获赞、投稿数量等独立统计。
  onBasic?.(basic);
  const bannerFallback = banner || card ? Promise.resolve(card) : getJSON<any>('/x/web-interface/card', { mid, photo: 'true' }).catch(() => null);
  const [[rel, up, nav], bannerCard] = await Promise.all([stats, bannerFallback]);
  return { ...basic, banner: https(banner || bannerCard?.space?.l_img || bannerCard?.space?.s_img), following: rel?.following ?? 0, follower: rel?.follower ?? 0,
    likes: up?.likes ?? 0, views: up?.archive?.view ?? 0, videoCount: nav?.video ?? 0 };
}

export type VideoOrder = 'pubdate' | 'click';

export interface SpaceCollection {
  id: BiliId; kind: 'season' | 'series'; name: string; cover: string; total: number;
}

export async function spaceCollections(mid: BiliId, page: number, signal?: AbortSignal): Promise<{ list: SpaceCollection[]; total: number }> {
  const d = await getJSON<any>('/x/polymer/web-space/seasons_series_list', { mid, page_num: page, page_size: 20 }, signal);
  const items = d.items_lists;
  const list: SpaceCollection[] = [];
  for (const [kind, entries] of [['season', items.seasons_list], ['series', items.series_list]] as const) {
    for (const entry of entries ?? []) {
      const meta = entry.meta;
      const id = positiveId(kind === 'season' ? meta.season_id : meta.series_id);
      if (!id) continue;
      list.push({ id, kind,
        name: meta.name, cover: https(meta.cover || entry.archives?.[0]?.pic), total: Number(meta.total) || 0 });
    }
  }
  return { list, total: items.page?.total ?? list.length };
}

export async function spaceCollectionVideos(mid: BiliId, collection: SpaceCollection, page: number, signal?: AbortSignal, reverse = false): Promise<{ list: Video[]; total: number }> {
  const d = collection.kind === 'season'
    ? await getJSON<any>('/x/polymer/web-space/seasons_archives_list', { mid, season_id: collection.id, page_num: page, page_size: 30, sort_reverse: String(reverse) }, signal)
    : await getJSON<any>('/x/series/archives', { mid, series_id: collection.id, pn: page, ps: 30, only_normal: 'true', sort: reverse ? 'asc' : 'desc' }, signal);
  const list: Video[] = (d.archives ?? []).map((v: any) => ({
    bvid: v.bvid || `av${v.aid}`, cid: 0, title: v.title, cover: https(v.pic), duration: Number(v.duration) || 0,
    author: v.owner?.name ?? '', mid: v.owner?.mid ?? v.upMid ?? mid, face: https(v.owner?.face),
    views: v.stat?.view ?? 0, danmaku: v.stat?.danmaku ?? 0, pubdate: v.pubdate ?? v.ctime ?? 0,
  }));
  return { list, total: d.page?.total ?? d.meta?.total ?? collection.total };
}

/** 搜索 / 合集匹配用的关键词归一化：合集名和视频标题的空格写法不一致（「从零开始的 AI 学习」vs「从零开始的AI学习」），去掉空白再比 */
export function normQuery(s: unknown): string {
  return String(s ?? '').toLowerCase().replace(/\s+/g, '');
}

export interface SpaceSearch {
  list: Video[];
  collections: SpaceCollection[];
  done: boolean;
  warning: boolean;
}

/** 每次继续搜索最多取一页投稿、一页合集目录和三页合集视频。 */
export function createSpaceSearch(mid: BiliId, keyword: string, order: VideoOrder, only?: SpaceCollection) {
  const query = normQuery(keyword);
  let uploadPage = 1, indexPage = 1;
  let uploadsDone = !!only, indexDone = !!only;
  let incomplete = false;
  const videos = new Map<string, Video>();
  const collections = new Map<string, SpaceCollection>();
  const uploadSeen = new Set<string>();
  type Pending = { collection: SpaceCollection; page: number; seen: Set<string> };
  const pending: Pending[] = only ? [{ collection: only, page: 1, seen: new Set() }] : [];

  return async (signal?: AbortSignal): Promise<SpaceSearch> => {
    signal?.throwIfAborted();
    let warning = incomplete;
    const [uploads, index] = await Promise.allSettled([
      uploadsDone ? Promise.resolve(null) : spaceVideos(mid, uploadPage, order, keyword, signal),
      indexDone ? Promise.resolve(null) : spaceCollections(mid, indexPage, signal),
    ]);
    signal?.throwIfAborted();
    if (uploads.status === 'fulfilled' && uploads.value) {
      const { list, total } = uploads.value;
      const fresh = list.filter(video => !uploadSeen.has(video.bvid));
      for (const video of fresh) { uploadSeen.add(video.bvid); videos.set(video.bvid, video); }
      // A repeated upstream page cannot advance the search; expose a partial-result warning.
      if (list.length && !fresh.length) warning = incomplete = true;
      uploadsDone = !fresh.length || uploadSeen.size >= total;
      uploadPage++;
    } else if (uploads.status === 'rejected') warning = true;
    if (index.status === 'fulfilled' && index.value) {
      const { list, total } = index.value;
      let added = 0;
      for (const collection of list) {
        const key = `${collection.kind}:${collection.id}`;
        if (collections.has(key)) continue;
        collections.set(key, collection);
        pending.push({ collection, page: 1, seen: new Set() });
        added++;
      }
      if (list.length && !added) warning = incomplete = true;
      indexDone = !added || collections.size >= total;
      indexPage++;
    } else if (index.status === 'rejected') warning = true;
    // Prioritize matching collection names, while retaining all other collections for title search.
    pending.sort((a, b) => Number(normQuery(b.collection.name).includes(query)) - Number(normQuery(a.collection.name).includes(query)));
    const batch = pending.splice(0, 3);
    const pages = await Promise.allSettled(batch.map(item => spaceCollectionVideos(mid, item.collection, item.page, signal)));
    if (signal?.aborted) { pending.unshift(...batch); signal.throwIfAborted(); }
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i], result = pages[i];
      if (result.status === 'rejected') { pending.push(item); warning = true; continue; }
      const { list, total } = result.value;
      const fresh = list.filter(video => !item.seen.has(video.bvid));
      const includeAll = !only && normQuery(item.collection.name).includes(query);
      for (const video of fresh) {
        item.seen.add(video.bvid);
        if (!videos.has(video.bvid) && (includeAll || normQuery(video.title).includes(query))) videos.set(video.bvid, video);
      }
      if (list.length && !fresh.length) warning = incomplete = true;
      if (fresh.length && item.seen.size < total) { item.page++; pending.push(item); }
    }
    return {
      list: [...videos.values()].sort((a, b) => order === 'click' ? b.views - a.views : b.pubdate - a.pubdate),
      collections: [...collections.values()].filter(collection => normQuery(collection.name).includes(query)),
      done: uploadsDone && indexDone && pending.length === 0,
      warning,
    };
  };
}

/** 投稿筛选：B 站原生空间「更多筛选」里的「充电专属」用的就是 special_type=charging */
export type VideoKind = 'all' | 'charging';

export async function spaceVideos(mid: BiliId, pn: number, order: VideoOrder, keyword = '', signal?: AbortSignal, kind: VideoKind = 'all', ps = 30): Promise<{ list: Video[]; total: number; charging: number }> {
  const params: Record<string, string | number> = { mid, ps, pn, order, tid: 0, keyword, order_avoided: 'true', platform: 'web', web_location: 1550101 };
  if (kind === 'charging') params.special_type = 'charging';
  const d = await getWbi<any>('/x/space/wbi/arc/search', params, signal);
  const list: Video[] = (d.list?.vlist ?? []).map((v: any) => ({
    bvid: v.bvid, cid: 0, title: v.title, cover: https(v.pic), duration: parseClock(v.length),
    author: v.author, mid: v.mid, face: '', views: Number(v.play) || 0, danmaku: v.video_review ?? 0, pubdate: v.created ?? 0,
    coop: v.is_union_video === 1 || undefined,
    // v0.51：充电专属等封面角标（B 站评论：插件页看不到充电专属标记）——接口给 elec_arc_badge 文案，
    // 老接口只给 is_charging_arc 时兜底成「充电专属」
    badge: String(v.elec_arc_badge || '').trim() || (v.is_charging_arc === 1 ? '充电专属' : undefined),
  }));
  // 不带筛选时接口在 list.slist 里给「充电专属」的总数，用来决定要不要显示筛选
  const slist: any[] = Array.isArray(d.list?.slist) ? d.list.slist : [];
  const charging = Number(slist.find((x) => x?.special_type === 'charging')?.count) || 0;
  return { list, total: d.page?.count ?? list.length, charging };
}

/** 最近投币 / 最近点赞的视频（v0.47，评论区：主页下方没有最近投币和点赞了）。对方没公开时 B 站返回 53013，这里返回 null，界面就不显示那个标签 */
export type Recent = 'coin' | 'like';
export async function spaceRecent(mid: BiliId, kind: Recent, signal?: AbortSignal): Promise<Video[] | null> {
  const r = await fetch(`https://api.bilibili.com/x/space/${kind}/video?vmid=${mid}`, { credentials: 'include', signal });
  const j = await readJson(r).catch(() => null);
  signal?.throwIfAborted();
  if (!j || j.code !== 0) return null;
  const arr: any[] = Array.isArray(j.data) ? j.data : (j.data?.list ?? []);
  return arr.filter((v) => v && (v.bvid || v.aid)).map((v) => ({
    bvid: v.bvid || `av${v.aid}`, cid: v.cid ?? 0, title: v.title ?? '', cover: https(v.pic), duration: Number(v.duration) || 0,
    author: v.owner?.name ?? '', mid: v.owner?.mid ?? 0, face: https(v.owner?.face), views: v.stat?.view ?? 0, danmaku: v.stat?.danmaku ?? 0, pubdate: v.pubdate ?? 0,
  }));
}

/** 关注 / 取关（act 1 关注，2 取关） */
export async function follow(mid: BiliId, on: boolean, csrf: string): Promise<boolean> {
  const body = new URLSearchParams({ fid: String(mid), act: on ? '1' : '2', re_src: '11', csrf });
  const r = await fetch('https://api.bilibili.com/x/relation/modify', { method: 'POST', credentials: 'include', body });
  const j = await readJson(r).catch(() => ({}));
  return j.code === 0;
}

/** v0.49：关注分组（B 站评论反馈：主页关注后不能选分组，再点一下就直接取关了） */
export interface FollowTag { id: string; name: string; count: number }
export async function followTags(): Promise<FollowTag[]> {
  const r = await fetch('https://api.bilibili.com/x/relation/tags', { credentials: 'include' }).then(readJson).catch(() => ({}));
  return (r.data ?? []).filter((t: any) => positiveId(t.tagid)).map((t: any) => ({ id: String(t.tagid), name: String(t.name), count: Number(t.count) || 0 }));
}
/** 这个 UP 当前所在的分组 id（默认分组为空） */
export async function userTags(mid: BiliId): Promise<string[]> {
  const r = await fetch(`https://api.bilibili.com/x/relation/tag/user?fid=${mid}`, { credentials: 'include' }).then(readJson).catch(() => ({}));
  return Object.keys(r.data ?? {}).filter(key => positiveId(key));
}
/** 设置分组（覆盖式；空数组 = 回到默认分组） */
export async function setUserTags(mid: BiliId, tags: string[], csrf: string): Promise<boolean> {
  const body = new URLSearchParams({ fids: String(mid), tagids: tags.length ? tags.join(',') : '0', csrf });
  const r = await fetch('https://api.bilibili.com/x/relation/tags/addUsers', { method: 'POST', credentials: 'include', body });
  return ((await readJson(r).catch(() => ({}))) as any).code === 0;
}
/** 拉黑 / 移出黑名单（relation/modify act 5 / 6；B 站评论反馈：空间页少了拉黑按钮） */
export async function block(mid: BiliId, on: boolean, csrf: string): Promise<boolean> {
  const body = new URLSearchParams({ fid: String(mid), act: on ? '5' : '6', re_src: '11', csrf });
  const r = await fetch('https://api.bilibili.com/x/relation/modify', { method: 'POST', credentials: 'include', body });
  return ((await readJson(r).catch(() => ({}))) as any).code === 0;
}

type FavPage = { id: BiliId; page: number };
type ClassicRound = {
  key: string;
  me?: BiliId;
  follow: BiliId[] | null;
  like: Video[] | null;
  coin: Video[] | null;
  favPages: FavPage[] | null;
  favBuffer: Video[];
  seen: Set<string>;
};
let classicRound: ClassicRound | null = null;

function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

async function classicFollowings(me: BiliId, signal: AbortSignal): Promise<BiliId[]> {
  const mids = new Map<string, BiliId>();
  for (let pn = 1; pn <= 5; pn++) {
    const d = await getJSON<{ list?: { mid: BiliId }[] }>('/x/relation/followings', { vmid: me, pn, ps: 50, order: 'desc' }, signal).catch(() => null);
    signal.throwIfAborted();
    const list = Array.isArray(d?.list) ? d.list : [];
    for (const item of list) if (positiveId(item?.mid)) mids.set(String(item.mid), item.mid);
    if (list.length < 50) break;
  }
  return shuffle([...mids.values()]);
}

async function followBatch(me: BiliId, pool: BiliId[] | null, limit: number, signal: AbortSignal) {
  const mids = pool ?? await classicFollowings(me, signal);
  const old = Date.now() / 1000 - 90 * 86400;
  const lists = await Promise.all(mids.slice(0, limit).map(async (mid, index) => {
    if (index) await new Promise((resolve) => setTimeout(resolve, index * 100));
    signal.throwIfAborted();
    const result = await spaceVideos(mid, 1, 'click', '', signal).catch(() => null);
    return result?.list.filter(video => video.pubdate && video.pubdate < old).slice(0, 3)
      .map(video => ({ ...video, reason: '关注老片' })) ?? [];
  }));
  return { list: lists.flat(), pool: mids.slice(limit), noFollowings: !pool && !mids.length };
}

async function recentBatch(me: BiliId, kind: Recent, pool: Video[] | null, limit: number, signal: AbortSignal) {
  const videos = pool ?? shuffle(await spaceRecent(me, kind, signal).catch(() => null) ?? []);
  const reason = kind === 'like' ? '赞过' : '投币过';
  return { list: videos.slice(0, limit).map(video => ({ ...video, reason })), pool: videos.slice(limit) };
}

async function classicFavPages(me: BiliId, signal: AbortSignal): Promise<FavPage[]> {
  type Folders = { list?: { id: BiliId; media_count: number }[] };
  const first = await getJSON<Folders>('/x/v3/fav/folder/created/list', { up_mid: me, pn: 1, ps: 50 }, signal).catch(() => null);
  signal.throwIfAborted();
  const all = Array.isArray(first?.list) && first.list.length ? first
    : await getJSON<Folders>('/x/v3/fav/folder/created/list-all', { up_mid: me }, signal).catch(() => null);
  const folders = Array.isArray(all?.list) ? all.list : [];
  return shuffle(folders.filter(folder => folder?.id && folder.media_count > 0).flatMap(folder =>
    Array.from({ length: Math.min(Math.ceil(folder.media_count / 20), 10) }, (_, i) => ({ id: folder.id, page: i + 1 })),
  )).slice(0, 60);
}

async function favBatch(me: BiliId, round: ClassicRound, limit: number, signal: AbortSignal) {
  const pages = round.favPages ?? await classicFavPages(me, signal);
  signal.throwIfAborted();
  const pick = round.favBuffer.length >= limit ? [] : pages.slice(0, round.favBuffer.length ? 1 : 2);
  const lists = await Promise.all(pick.map(async ({ id, page }) => {
    const data = await getJSON<{ medias: any[] | null }>('/x/v3/fav/resource/list', { media_id: id, pn: page, ps: 20, platform: 'web' }, signal).catch(() => null);
    const medias = Array.isArray(data?.medias) ? data.medias : [];
    return medias.filter(m => m?.type === 2 && m.bvid && m.attr === 0).map(m => ({
      ...mediaVideo(m), pubdate: m.pubtime || m.ctime || m.fav_time || 0, reason: '收藏过',
    }));
  }));
  const videos = [...round.favBuffer, ...shuffle(lists.flat())];
  return { list: videos.slice(0, limit), pages: pages.slice(pick.length), buffer: videos.slice(limit) };
}

/** 并行读取来源，整批结束后才推进本轮的队列和去重记录。 */
export async function followClassics(signal: AbortSignal, sources: readonly ClassicSource[] = CLASSIC_SOURCES): Promise<{ list: Video[]; done: boolean }> {
  signal.throwIfAborted();
  const active = normalizeClassicSources(sources);
  const key = active.join();
  if (classicRound?.key !== key) {
    classicRound = { key, follow: null, like: null, coin: null, favPages: null, favBuffer: [], seen: new Set() };
  }
  const round = classicRound;
  const me = round.me ?? (await account())?.mid;
  signal.throwIfAborted();
  if (!me) throw new Error('登录后才能看老片回顾');
  const single = active.length === 1;
  const limit = single ? 12 : 4;
  const [follow, like, coin, fav] = await Promise.all([
    active.includes('follow') ? followBatch(me, round.follow, single ? 4 : 2, signal) : null,
    active.includes('like') ? recentBatch(me, 'like', round.like, limit, signal) : null,
    active.includes('coin') ? recentBatch(me, 'coin', round.coin, limit, signal) : null,
    active.includes('fav') ? favBatch(me, round, limit, signal) : null,
  ]);
  signal.throwIfAborted();
  if (classicRound !== round) throw new DOMException('回顾轮次已更换', 'AbortError');
  const seen = new Set(round.seen);
  const list = [follow, like, coin, fav].flatMap(batch => batch?.list ?? []).filter(video => {
    if (!video.bvid || seen.has(video.bvid)) return false;
    seen.add(video.bvid);
    return true;
  });
  const done = !follow?.pool.length && !like?.pool.length && !coin?.pool.length && !fav?.pages.length && !fav?.buffer.length;
  if (done && !seen.size) {
    resetClassics();
    throw new Error(single && follow?.noFollowings ? '还没有关注的 UP 主，或关注列表不公开' : '所选来源暂时没有可回顾的视频');
  }
  classicRound = {
    key, me, seen, follow: follow?.pool ?? null, like: like?.pool ?? null, coin: coin?.pool ?? null,
    favPages: fav?.pages ?? null, favBuffer: fav?.buffer ?? [],
  };
  return { list: shuffle(list), done };
}
export const resetClassics = () => { classicRound = null; };
