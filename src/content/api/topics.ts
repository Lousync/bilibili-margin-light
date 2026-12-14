import { positiveId } from '../../shared/json';
import {
  newHomeTopicSourceId, type HomeTopic, type HomeTopicSource,
} from '../../shared/settings';
import type { Video } from './feed';
import { getJSON, https } from './http';
import { historyList } from './history';
import { spaceCollectionVideos, spaceCollections, type SpaceCollection } from './space';

/** 首页主题：把课程合集 / 系列 / 单集按主题聚合，并读取观看历史标记进度。 */

export type TopicInputRef =
  | { type: 'collection'; mid: string; sid: string; kind: 'season' | 'series' | null }
  | { type: 'video'; bvid: string };

export type TopicResolveResult =
  | { type: 'source'; source: HomeTopicSource }
  | { type: 'video-in-collection'; source: HomeTopicSource; collection: HomeTopicSource };

export type TopicVideoState = 'watched' | 'partial' | 'none';
export interface TopicVideo {
  video: Video;
  state: TopicVideoState;
  /** 已看到秒数 */
  progress: number;
  /** 最近一次观看时间，用于决定继续学习的位置 */
  viewAt: number;
}

export interface TopicSourceSection {
  id: string;
  kind: HomeTopicSource['kind'];
  name: string;
  cover: string;
  url: string;
  total: number;
  videos: TopicVideo[];
  watched: number;
  error: string;
  partial: boolean;
}
export interface TopicSection {
  id: string;
  name: string;
  sources: TopicSourceSection[];
  total: number;
  watched: number;
  continueUrl: string;
  continueTitle: string;
  continueLabel: string;
  continueState: 'start' | 'continue' | 'restart' | 'open';
  partial: boolean;
}
export interface TopicFeedResult {
  sections: TopicSection[];
  /** 是否成功读取观看历史；未登录时为 false */
  history: boolean;
  partial: boolean;
}

export interface HistoryEntry { progress: number; duration: number; viewAt: number }
export interface LoadedSource {
  source: HomeTopicSource;
  videos: Video[];
  total: number;
  error: string;
  partial: boolean;
}

const SOURCE_TTL = 10 * 60_000;
const HISTORY_TTL = 3 * 60_000;
const HISTORY_PAGES = 8;
const MAX_SOURCE_VIDEOS = 200;
const PAGE_SIZE = 30;

let historyCache: { at: number; map: Map<string, HistoryEntry>; ok: boolean } | null = null;
const sourceCache = new Map<string, { at: number; entry: LoadedSource }>();

const normalizeBvid = (value: string): string => value.replace(/^bv/i, 'BV');

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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

const errorText = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  return text.trim().slice(0, 160) || '来源暂时不可用';
};

export const topicVideoUrl = (bvid: string): string => `https://www.bilibili.com/video/${bvid}`;

export function topicSourceUrl(source: Pick<HomeTopicSource, 'kind' | 'mid' | 'sid'>): string {
  if (source.kind === 'video') return topicVideoUrl(source.sid);
  return `https://space.bilibili.com/${source.mid}/lists/${source.sid}?type=${source.kind}`;
}

/**
 * 接受合集/系列链接、视频链接和裸 BV 号。
 * 合集链接不带 type 时先按 season 查，再按 series 查。
 */
export function parseTopicInput(value: string): TopicInputRef | null {
  const raw = value.trim();
  if (!raw) return null;
  const bareBv = /^BV[0-9A-Za-z]{10}$/i.exec(raw);
  if (bareBv) return { type: 'video', bvid: normalizeBvid(bareBv[0]) };

  // 兼容 B 站分享文案：从「【标题】 https://…」里提取链接；没有链接时再找文案里的 BV 号。
  const urlText = /https?:\/\/[^\s"'<>]+/i.exec(raw)?.[0]?.replace(/[)\].,，。；;、]+$/g, '') ?? '';
  const bvAnywhere = /(BV[0-9A-Za-z]{10})/i.exec(raw)?.[1] ?? '';
  if (!urlText && bvAnywhere) return { type: 'video', bvid: normalizeBvid(bvAnywhere) };

  let url: URL;
  try {
    url = new URL(urlText || raw, 'https://www.bilibili.com');
  } catch {
    return bvAnywhere ? { type: 'video', bvid: normalizeBvid(bvAnywhere) } : null;
  }
  if (!/^(?:[a-z0-9-]+\.)*bilibili\.com$/i.test(url.hostname)) return null;

  const video = /\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/i.exec(url.pathname);
  if (video) return { type: 'video', bvid: normalizeBvid(video[1]) };

  const list = /^\/(\d+)\/lists\/(\d+)\/?$/.exec(url.pathname);
  if (list) {
    if (!/^[1-9]\d{0,19}$/.test(list[1]) || !/^[1-9]\d{0,19}$/.test(list[2])) return null;
    const type = url.searchParams.get('type');
    return {
      type: 'collection', mid: list[1], sid: list[2],
      kind: type === 'season' || type === 'series' ? type : null,
    };
  }

  const legacySeason = /^\/(\d+)\/channel\/collectiondetail\/?$/.exec(url.pathname);
  const legacySeries = /^\/(\d+)\/channel\/seriesdetail\/?$/.exec(url.pathname);
  if (legacySeason || legacySeries) {
    const sid = url.searchParams.get('sid') ?? '';
    const mid = (legacySeason ?? legacySeries)![1];
    if (!/^[1-9]\d{0,19}$/.test(sid) || !/^[1-9]\d{0,19}$/.test(mid)) return null;
    return { type: 'collection', mid, sid, kind: legacySeries ? 'series' : 'season' };
  }

  const listPage = /^\/list\/(\d+)\/?$/.exec(url.pathname);
  if (listPage) {
    const sid = url.searchParams.get('sid') ?? '';
    if (!/^[1-9]\d{0,19}$/.test(sid) || !/^[1-9]\d{0,19}$/.test(listPage[1])) return null;
    const type = url.searchParams.get('type');
    return {
      type: 'collection', mid: listPage[1], sid,
      kind: type === 'season' || type === 'series' ? type : null,
    };
  }
  return null;
}

function sourceFromCollection(collection: SpaceCollection, mid: string): HomeTopicSource {
  return {
    id: newHomeTopicSourceId(),
    kind: collection.kind,
    mid,
    sid: String(collection.id),
    name: (collection.name || (collection.kind === 'season' ? '合集' : '系列')).slice(0, 120),
    cover: https(collection.cover),
    total: Math.max(0, Number(collection.total) || 0),
  };
}

async function resolveCollection(
  mid: string,
  sid: string,
  kindHint: 'season' | 'series' | null,
  signal?: AbortSignal,
): Promise<HomeTopicSource> {
  for (let page = 1; page <= 5; page++) {
    signal?.throwIfAborted();
    let data: Awaited<ReturnType<typeof spaceCollections>>;
    try {
      data = await spaceCollections(mid, page, signal);
    } catch (error) {
      // 第一页失败通常是真的没权限/网络问题；后续页失败时，前几页已经确认没有目标。
      if (page === 1 || signal?.aborted) throw error;
      break;
    }
    const hit = data.list.find((collection) =>
      String(collection.id) === sid && (!kindHint || collection.kind === kindHint));
    if (hit) return sourceFromCollection(hit, mid);
    if (!data.list.length || page * 20 >= data.total) break;
  }
  throw new Error(kindHint === 'series' ? '没有找到这个系列，请确认链接和公开状态'
    : kindHint === 'season' ? '没有找到这个合集，请确认链接和公开状态'
      : '没有找到这个合集或系列，请确认链接和公开状态');
}

function seasonTotal(season: any): number {
  const sections = Array.isArray(season?.sections) ? season.sections : [];
  let count = 0;
  for (const section of sections) {
    if (Array.isArray(section?.episodes)) count += section.episodes.length;
  }
  return count || Number(positiveId(season?.ep_count)) || 0;
}

async function resolveVideo(bvid: string, signal?: AbortSignal): Promise<TopicResolveResult> {
  const data = await getJSON<any>('/x/web-interface/view', { bvid }, signal);
  const actual = normalizeBvid(String(data?.bvid || bvid));
  if (!data?.bvid || !/^BV[0-9A-Za-z]{10}$/.test(actual)) throw new Error('视频不存在或暂时不可用');
  const source: HomeTopicSource = {
    id: newHomeTopicSourceId(),
    kind: 'video',
    mid: String(positiveId(data.owner?.mid) ?? ''),
    sid: actual,
    name: String(data.title || '单集视频').trim().slice(0, 120) || '单集视频',
    cover: https(data.pic),
    total: 1,
  };
  const season = data.ugc_season;
  const seasonId = positiveId(season?.id);
  const seasonMid = positiveId(season?.mid) ?? positiveId(data.owner?.mid);
  if (season && seasonId && seasonMid) {
    return {
      type: 'video-in-collection',
      source,
      collection: {
        id: newHomeTopicSourceId(),
        kind: 'season',
        mid: String(seasonMid),
        sid: String(seasonId),
        name: String(season.title || '合集').trim().slice(0, 120) || '合集',
        cover: https(season.cover) || source.cover,
        total: seasonTotal(season),
      },
    };
  }
  return { type: 'source', source };
}

/** 解析并补全一个主题来源的标题、封面和集数。 */
export async function resolveTopicInput(input: string, signal?: AbortSignal): Promise<TopicResolveResult> {
  const ref = parseTopicInput(input);
  if (!ref) throw new Error('请粘贴 B 站合集、系列或视频链接，也可以直接粘贴 BV 号');
  if (ref.type === 'video') return resolveVideo(ref.bvid, signal);
  return { type: 'source', source: await resolveCollection(ref.mid, ref.sid, ref.kind, signal) };
}

async function fetchCollection(source: HomeTopicSource, signal?: AbortSignal): Promise<LoadedSource> {
  const collection: SpaceCollection = {
    id: source.sid, kind: source.kind === 'series' ? 'series' : 'season',
    name: source.name, cover: source.cover, total: source.total,
  };
  const videos: Video[] = [];
  const seen = new Set<string>();
  let total = source.total;
  let failed = '';
  for (let page = 1; page <= Math.ceil(MAX_SOURCE_VIDEOS / PAGE_SIZE); page++) {
    signal?.throwIfAborted();
    let result: Awaited<ReturnType<typeof spaceCollectionVideos>>;
    try {
      // 合集默认按分集顺序；系列接口的默认排序是新到旧，用 asc 才是从第一集开始。
      result = await spaceCollectionVideos(source.mid, collection, page, signal, source.kind === 'series');
    } catch (error) {
      if (signal?.aborted) throw error;
      failed = errorText(error);
      break;
    }
    total = Math.max(total, Number(result.total) || 0);
    let added = 0;
    for (const video of result.list) {
      if (!video.bvid || seen.has(video.bvid)) continue;
      seen.add(video.bvid);
      videos.push(video);
      added++;
      if (videos.length >= MAX_SOURCE_VIDEOS) break;
    }
    if (!added || result.list.length < PAGE_SIZE || videos.length >= MAX_SOURCE_VIDEOS || (total && videos.length >= total)) break;
    // 合集页较多时稍微让出请求节奏，避免一次打开主题页打出过多并发。
    await sleep(40);
  }
  return {
    source,
    videos,
    total: Math.max(total, videos.length),
    error: failed,
    partial: !!failed || (total > videos.length && videos.length >= MAX_SOURCE_VIDEOS),
  };
}

async function fetchVideo(source: HomeTopicSource, signal?: AbortSignal): Promise<LoadedSource> {
  try {
    const data = await getJSON<any>('/x/web-interface/view', { bvid: source.sid }, signal);
    const bvid = normalizeBvid(String(data?.bvid || source.sid));
    if (!data?.bvid || !/^BV[0-9A-Za-z]{10}$/.test(bvid)) throw new Error('视频不存在或暂时不可用');
    const video: Video = {
      bvid,
      cid: positiveId(data.cid) ?? 0,
      title: String(data.title || source.name),
      cover: https(data.pic) || source.cover,
      duration: Number(data.duration) || 0,
      author: String(data.owner?.name || ''),
      mid: positiveId(data.owner?.mid) ?? 0,
      face: https(data.owner?.face),
      views: Number(data.stat?.view) || 0,
      danmaku: Number(data.stat?.danmaku) || 0,
      pubdate: Number(data.pubdate) || 0,
    };
    return { source, videos: [video], total: 1, error: '', partial: false };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { source, videos: [], total: 1, error: errorText(error), partial: true };
  }
}

async function loadSource(source: HomeTopicSource, signal: AbortSignal | undefined, refresh: boolean): Promise<LoadedSource> {
  const key = `${source.kind}:${source.mid}:${source.sid}`;
  const hit = sourceCache.get(key);
  if (!refresh && hit && Date.now() - hit.at < SOURCE_TTL) return { ...hit.entry, source };
  const entry = source.kind === 'video'
    ? await fetchVideo(source, signal)
    : await fetchCollection(source, signal);
  if (signal?.aborted) throw signal.reason ?? new Error('已取消');
  if (entry.videos.length || !hit) sourceCache.set(key, { at: Date.now(), entry });
  if (!entry.videos.length && hit) return { ...hit.entry, source, error: entry.error, partial: true };
  return entry;
}

async function loadHistory(signal: AbortSignal | undefined, refresh: boolean): Promise<{ map: Map<string, HistoryEntry>; ok: boolean }> {
  if (!refresh && historyCache && Date.now() - historyCache.at < HISTORY_TTL) {
    return { map: historyCache.map, ok: historyCache.ok };
  }
  const map = new Map<string, HistoryEntry>();
  let ok = true;
  let cursor: Awaited<ReturnType<typeof historyList>>['cursor'] = null;
  try {
    for (let page = 0; page < HISTORY_PAGES; page++) {
      signal?.throwIfAborted();
      const result = await historyList('archive', cursor);
      for (const item of result.list) {
        const match = /\/video\/(BV[0-9A-Za-z]{10})(?:[/?#]|$)/.exec(item.url);
        if (!match) continue;
        const bvid = normalizeBvid(match[1]);
        const previous = map.get(bvid);
        if (!previous || item.viewAt > previous.viewAt) {
          map.set(bvid, { progress: item.progress || 0, duration: item.duration || 0, viewAt: item.viewAt || 0 });
        }
      }
      cursor = result.cursor;
      if (!cursor) break;
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    ok = false;
  }
  // 失败（常见于未登录）只缓存 1 分钟，登录后很快能恢复进度。
  historyCache = { at: Date.now() - (ok ? 0 : HISTORY_TTL - 60_000), map, ok };
  return { map, ok };
}

function progressState(video: Video, history: Map<string, HistoryEntry>, historyOk: boolean): TopicVideoState {
  if (!historyOk) return 'none';
  const entry = history.get(video.bvid);
  if (!entry) return 'none';
  const duration = video.duration || entry.duration;
  if (duration > 0 && entry.progress >= Math.max(0, duration - 8)) return 'watched';
  if (entry.progress > 0) return 'partial';
  return 'none';
}

/** 纯聚合函数，方便单测；网络数据由 topicFeed 准备。 */
export function buildTopicSections(
  topics: HomeTopic[],
  loaded: ReadonlyMap<string, LoadedSource[]>,
  history: Map<string, HistoryEntry>,
  historyOk: boolean,
): TopicSection[] {
  const out: TopicSection[] = [];
  for (const topic of topics) {
    const sources = loaded.get(topic.id) ?? [];
    if (!sources.length) continue;
    const sourceSections: TopicSourceSection[] = [];
    for (const entry of sources) {
      const videos: TopicVideo[] = entry.videos.map((video) => {
        const state = progressState(video, history, historyOk);
        const watched = history.get(video.bvid);
        return {
          video,
          state,
          progress: state === 'none' ? 0 : watched?.progress ?? 0,
          viewAt: state === 'none' ? 0 : watched?.viewAt ?? 0,
        };
      });
      sourceSections.push({
        id: entry.source.id,
        kind: entry.source.kind,
        name: entry.source.name,
        cover: entry.source.cover,
        url: topicSourceUrl(entry.source),
        total: Math.max(entry.total, videos.length),
        videos,
        watched: videos.filter((video) => video.state === 'watched').length,
        error: entry.error,
        partial: entry.partial,
      });
    }
    const all = sourceSections.flatMap((source) => source.videos);
    if (!all.length && !sourceSections.some((source) => source.error)) continue;
    const watched = all.filter((video) => video.state === 'watched').length;
    const allWatched = historyOk && all.length > 0 && all.every((video) => video.state === 'watched');
    const started = all.some((video) => video.state !== 'none');
    // 有看到一半的视频就回到那一集；否则从最近看完的下一集继续，再退回第一集未看完的。
    const partials = all.filter((video) => video.state === 'partial').sort((a, b) => b.viewAt - a.viewAt);
    const lastWatched = all.filter((video) => video.state === 'watched').sort((a, b) => b.viewAt - a.viewAt)[0];
    const afterLast = lastWatched ? all.slice(all.indexOf(lastWatched) + 1).find((video) => video.state !== 'watched') : undefined;
    const continueVideo = partials[0] ?? afterLast ?? all.find((video) => video.state !== 'watched') ?? all[0];
    const firstSource = sourceSections.find((source) => source.videos.includes(continueVideo)) ?? sourceSections[0];
    const continueIndex = firstSource ? firstSource.videos.indexOf(continueVideo) + 1 : 0;
    const continueState: TopicSection['continueState'] = !continueVideo
      ? 'open'
      : !historyOk || !started
        ? 'start'
        : allWatched ? 'restart' : 'continue';
    const continueLabel = continueVideo
      ? firstSource.total > 1 && continueIndex > 0
        ? `${firstSource.name} · 第 ${continueIndex} 集`
        : firstSource.name
      : firstSource?.name ?? '';
    out.push({
      id: topic.id,
      name: topic.name,
      sources: sourceSections,
      total: all.length,
      watched,
      continueUrl: continueVideo ? topicVideoUrl(continueVideo.video.bvid) : firstSource?.url ?? '',
      continueTitle: continueVideo?.video.title ?? firstSource?.name ?? '',
      continueLabel,
      continueState,
      partial: sourceSections.some((source) => source.partial || !!source.error),
    });
  }
  return out;
}

/** 读取主题里所有来源的视频和观看历史；只读，不修改 B 站数据。 */
export async function topicFeed(
  topics: HomeTopic[],
  opts: { signal?: AbortSignal; refresh?: boolean } = {},
): Promise<TopicFeedResult> {
  // 取消时 mapLimit 会先抛错；历史请求也要吞掉 abort，避免留下未处理的 rejection。
  const historyPromise = loadHistory(opts.signal, !!opts.refresh)
    .catch(() => ({ map: new Map<string, HistoryEntry>(), ok: false }));
  const flat: Array<{ topicId: string; source: HomeTopicSource }> = [];
  for (const topic of topics) {
    for (const source of topic.sources) {
      if (source.kind === 'video' ? /^BV[0-9A-Za-z]{10}$/.test(source.sid) : /^[1-9]\d{0,19}$/.test(source.sid) && /^[1-9]\d{0,19}$/.test(source.mid)) {
        flat.push({ topicId: topic.id, source });
      }
    }
  }
  const results = await mapLimit(flat, 2, (item) => loadSource(item.source, opts.signal, !!opts.refresh));
  if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('已取消');
  const loaded = new Map<string, LoadedSource[]>();
  flat.forEach((item, index) => {
    const list = loaded.get(item.topicId) ?? [];
    list.push(results[index]);
    loaded.set(item.topicId, list);
  });
  const history = await historyPromise;
  const sections = buildTopicSections(topics, loaded, history.map, history.ok);
  return {
    sections,
    history: history.ok,
    partial: sections.some((section) => section.partial),
  };
}

/** 设置变更或测试里需要丢弃缓存时调用。 */
export function clearTopicCache(): void {
  historyCache = null;
  sourceCache.clear();
}
