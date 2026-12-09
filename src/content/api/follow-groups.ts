import { positiveId, type BiliId } from '../../shared/json';
import type { HomeGroup } from '../../shared/settings';
import type { Video } from './feed';
import { getJSON, https, nav } from './http';
import { spaceVideos } from './space';

/** 首页手动分组的数据层：关注列表 → 每个 UP 的最新投稿 → 按分组聚合。 */
export interface FollowedUp { mid: BiliId; name: string; face: string }
export interface GroupSection {
  id: string;
  name: string;
  /** 这一组有多少位 UP（不是视频数） */
  count: number;
  videos: Video[];
  ungrouped?: boolean;
}
export interface GroupFeedResult {
  sections: GroupSection[];
  login: boolean;
  /** 有 UP 的投稿没取到（限流/隐私/网络），界面可以提示“部分未加载” */
  partial: boolean;
  totalFollowings: number;
}

export class GroupLoginError extends Error {
  constructor() { super('请先登录 B 站'); }
}

const TTL = 10 * 60_000;
const REQUEST_GAP = 120;
const MAX_UPS = 120;

interface UpsCache { at: number; me: BiliId; total: number; list: FollowedUp[] }
let upsCache: UpsCache | null = null;
const videoCache = new Map<string, { at: number; list: Video[] }>();
let lastRequestAt = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 限制 WBI 请求的启动频率，避免一次刷新几十个空间页时被 B 站限流。 */
async function throttle(signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, REQUEST_GAP - (now - lastRequestAt));
  lastRequestAt = now + wait;
  if (wait) await sleep(wait);
  signal?.throwIfAborted();
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      out[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return out;
}

/** 当前账号的关注列表；按最近互动排序，最多取 10 页（500 位）。 */
export async function followedUps(signal?: AbortSignal, refresh = false): Promise<UpsCache & { partial: boolean }> {
  if (!refresh && upsCache && Date.now() - upsCache.at < TTL) {
    return { ...upsCache, partial: upsCache.list.length < upsCache.total };
  }
  const info = await nav(refresh).catch(() => null);
  const me = positiveId(info?.mid);
  if (!info?.isLogin || !me) throw new GroupLoginError();

  const list: FollowedUp[] = [];
  const seen = new Set<string>();
  let total = 0;
  let partial = false;
  for (let page = 1; page <= 10; page++) {
    let data: { list?: unknown[]; total?: number } | null;
    try {
      data = await getJSON<{ list?: unknown[]; total?: number }>(
        '/x/relation/followings', { vmid: me, pn: page, ps: 50, order: 'mtime' }, signal,
      );
    } catch (error) {
      if (page === 1) throw error;
      partial = true;
      break;
    }
    total = Number(data?.total) || total;
    const rows = Array.isArray(data?.list) ? data.list : [];
    for (const raw of rows) {
      if (!raw || typeof raw !== 'object') continue;
      const row = raw as Record<string, unknown>;
      const mid = positiveId(row.mid);
      if (!mid || seen.has(String(mid))) continue;
      seen.add(String(mid));
      list.push({ mid, name: String(row.uname || ''), face: https(String(row.face || '')) });
    }
    if (rows.length < 50) break;
    if (page === 10) partial = true;
  }
  upsCache = { at: Date.now(), me, total: total || list.length, list };
  return { ...upsCache, partial };
}

/** 一个 UP 最近 5 条投稿；失败时退回旧缓存，界面只标记 partial。 */
async function latestForUp(up: FollowedUp, signal: AbortSignal | undefined, refresh: boolean): Promise<{ list: Video[]; ok: boolean }> {
  const key = String(up.mid);
  const hit = videoCache.get(key);
  if (!refresh && hit && Date.now() - hit.at < TTL) return { list: hit.list, ok: true };
  try {
    await throttle(signal);
    const result = await spaceVideos(up.mid, 1, 'pubdate', '', signal, 'all', 5);
    const list = result.list.filter((video) => video.bvid).slice(0, 5);
    videoCache.set(key, { at: Date.now(), list });
    return { list, ok: true };
  } catch (error) {
    if (signal?.aborted) return { list: hit?.list ?? [], ok: false };
    if (hit) return { list: hit.list, ok: false };
    videoCache.set(key, { at: Date.now(), list: [] });
    return { list: [], ok: false };
  }
}

function collectVideos(members: FollowedUp[], byMid: Map<string, Video[]>, cap: number): Video[] {
  const buckets = members.map((member) =>
    (byMid.get(String(member.mid)) ?? [])
      .filter((video) => video.bvid)
      .sort((a, b) => (b.pubdate || 0) - (a.pubdate || 0)),
  );
  const videos: Video[] = [];
  const seen = new Set<string>();
  // 先保证每位 UP 的最新一条都出现，再轮流补第二条、第三条，
  // 避免某个高产 UP 用连续投稿占满整个分组首屏。
  for (let round = 0; videos.length < cap; round++) {
    const batch: Video[] = [];
    for (const bucket of buckets) {
      const video = bucket[round];
      if (!video || seen.has(video.bvid)) continue;
      seen.add(video.bvid);
      batch.push(video);
    }
    if (!batch.length) break;
    batch.sort((a, b) => (b.pubdate || 0) - (a.pubdate || 0));
    videos.push(...batch);
  }
  return videos.slice(0, cap);
}

/** 纯聚合函数，方便单测；网络数据由 groupFeed 准备。 */
export function buildSections(
  groups: HomeGroup[],
  followings: FollowedUp[],
  byMid: ReadonlyMap<string, Video[]>,
  opts: { size: number; includeUngrouped: boolean },
): GroupSection[] {
  const byId = new Map(followings.map((up) => [String(up.mid), up]));
  const cap = Math.max(opts.size * 3, 24);
  const grouped = new Set<string>();
  const sections: GroupSection[] = [];
  for (const group of groups) {
    const members: FollowedUp[] = [];
    const seen = new Set<string>();
    for (const mid of group.mids) {
      const key = String(mid);
      if (seen.has(key)) continue;
      seen.add(key);
      const up = byId.get(key);
      if (up) { members.push(up); grouped.add(key); }
    }
    if (!members.length) continue;
    sections.push({
      id: group.id,
      name: group.name,
      count: members.length,
      videos: collectVideos(members, byMid as Map<string, Video[]>, cap),
    });
  }

  // 还没配置任何分组（或分组里没有有效 UP）时，回退成一条「全部关注」，避免首页空白。
  if (!sections.length && followings.length) {
    sections.push({
      id: 'all',
      name: '全部关注',
      count: followings.length,
      videos: collectVideos(followings, byMid as Map<string, Video[]>, cap),
      ungrouped: true,
    });
    return sections;
  }

  if (opts.includeUngrouped) {
    const rest = followings.filter((up) => !grouped.has(String(up.mid)));
    if (rest.length) {
      sections.push({
        id: 'ungrouped',
        name: '未分组',
        count: rest.length,
        videos: collectVideos(rest, byMid as Map<string, Video[]>, cap),
        ungrouped: true,
      });
    }
  }
  return sections;
}

/**
 * 读取所有需要出现在首页的关注 UP，按分组聚合。
 * - 分组为空时回退成「全部关注」；
 * - 只 fetch 当前分组用到的 UP，不读取视频之外的账号数据；
 * - 每个 UP 最多 5 条，聚合后每组最多 size × 3 条，够首页展开一次。
 */
export async function groupFeed(
  groups: HomeGroup[],
  opts: { size: number; includeUngrouped: boolean; signal?: AbortSignal; refresh?: boolean },
): Promise<GroupFeedResult> {
  let following: Awaited<ReturnType<typeof followedUps>>;
  try {
    following = await followedUps(opts.signal, !!opts.refresh);
  } catch (error) {
    if (error instanceof GroupLoginError) return { sections: [], login: false, partial: false, totalFollowings: 0 };
    throw error;
  }

  const byId = new Map(following.list.map((up) => [String(up.mid), up]));
  const needed = new Map<string, FollowedUp>();
  const add = (up: FollowedUp | undefined) => {
    if (up && needed.size < MAX_UPS) needed.set(String(up.mid), up);
  };
  for (const group of groups) {
    for (const mid of group.mids) add(byId.get(String(mid)));
  }
  if (opts.includeUngrouped || !groups.length) {
    for (const up of following.list) add(up);
  }
  // 分组存在但全是没有有效 mid 的空组时，buildSections 会回退成「全部关注」；
  // 这里也要把关注列表拉进来，否则回退区块会是空的。
  if (!needed.size && following.list.length) {
    for (const up of following.list) add(up);
  }

  const targets = [...needed.values()];
  const results = await mapLimit(targets, 3, (up) => latestForUp(up, opts.signal, !!opts.refresh));
  if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('已取消');

  const videosByMid = new Map<string, Video[]>();
  let partial = following.partial;
  targets.forEach((up, index) => {
    videosByMid.set(String(up.mid), results[index].list);
    if (!results[index].ok) partial = true;
  });

  return {
    sections: buildSections(groups, following.list, videosByMid, {
      size: opts.size,
      includeUngrouped: opts.includeUngrouped,
    }),
    login: true,
    partial,
    totalFollowings: following.total,
  };
}

/** 设置变化或用户点刷新时调用；下一次 groupFeed 会重新拉 UP 列表和投稿。 */
export function clearGroupFeedCache(): void {
  upsCache = null;
  videoCache.clear();
  lastRequestAt = 0;
}
