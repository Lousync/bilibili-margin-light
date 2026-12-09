import { folders, folderVideos, type Folder } from './fav';
import type { Video } from './feed';

/** 首页「收藏夹」tab 的数据层：选中的收藏夹 → 每个夹子最近一页视频。 */
export interface HomeFavSection {
  id: string;
  name: string;
  /** 收藏夹里的总视频数（不是本次加载数） */
  count: number;
  cover: string;
  private: boolean;
  videos: Video[];
}
export interface HomeFavResult {
  sections: HomeFavSection[];
  login: boolean;
  /** 有收藏夹/视频没取到（分页上限、隐私、网络），界面可提示“部分未加载” */
  partial: boolean;
  totalFolders: number;
}

const TTL = 10 * 60_000;
const MAX_FOLDER_PAGES = 5;

interface FolderCache { at: number; list: Folder[]; partial: boolean }
let folderCache: FolderCache | null = null;
const videoCache = new Map<string, { at: number; list: Video[]; ok: boolean }>();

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

async function loadFolders(refresh: boolean): Promise<{ list: Folder[]; login: boolean; partial: boolean }> {
  if (!refresh && folderCache && Date.now() - folderCache.at < TTL) {
    return { list: folderCache.list, login: true, partial: folderCache.partial };
  }
  const list: Folder[] = [];
  const seen = new Set<string>();
  let partial = false;
  for (let page = 1; page <= MAX_FOLDER_PAGES; page++) {
    let part: Folder[] | null;
    try {
      part = await folders(false, page);
    } catch {
      if (page === 1) throw new Error('收藏夹列表加载失败，请重试');
      partial = true;
      break;
    }
    if (part === null) return { list: [], login: false, partial: false };
    for (const folder of part) {
      const id = String(folder.id);
      if (seen.has(id)) continue;
      seen.add(id);
      list.push(folder);
    }
    if (part.length < 50) break;
    if (page === MAX_FOLDER_PAGES) partial = true;
  }
  folderCache = { at: Date.now(), list, partial };
  return { list, login: true, partial };
}

/** 一个收藏夹最近 20 条视频；缓存 10 分钟，失败时退回旧缓存。 */
async function latestVideos(id: string, refresh: boolean): Promise<{ list: Video[]; ok: boolean }> {
  const key = String(id);
  const hit = videoCache.get(key);
  if (!refresh && hit && Date.now() - hit.at < TTL) return { list: hit.list, ok: hit.ok };
  try {
    const page = await folderVideos(id, 1);
    const list = page.list.filter((video) => video.bvid)
      .sort((a, b) => (b.pubdate || 0) - (a.pubdate || 0));
    videoCache.set(key, { at: Date.now(), list, ok: true });
    return { list, ok: true };
  } catch {
    if (hit) return { list: hit.list, ok: false };
    videoCache.set(key, { at: Date.now(), list: [], ok: false });
    return { list: [], ok: false };
  }
}

/** 纯聚合函数，方便单测；顺序跟随用户选择的收藏夹顺序。 */
export function buildFavSections(
  ids: string[],
  all: Folder[],
  videosById: ReadonlyMap<string, Video[]>,
): HomeFavSection[] {
  const byId = new Map(all.map((folder) => [String(folder.id), folder]));
  const out: HomeFavSection[] = [];
  for (const raw of ids) {
    const id = String(raw);
    const folder = byId.get(id);
    if (!folder) continue;
    out.push({
      id,
      name: folder.title,
      count: folder.count,
      cover: folder.cover,
      private: folder.isPrivate,
      videos: videosById.get(id) ?? [],
    });
  }
  return out;
}

export async function homeFavorites(
  ids: string[],
  opts: { size: number; signal?: AbortSignal; refresh?: boolean },
): Promise<HomeFavResult> {
  const info = await loadFolders(!!opts.refresh);
  if (!info.login) return { sections: [], login: false, partial: false, totalFolders: 0 };

  const selected: string[] = [];
  for (const raw of ids) {
    const id = String(raw);
    if (!selected.includes(id)) selected.push(id);
  }
  const valid = selected
    .map((id) => info.list.find((folder) => String(folder.id) === id))
    .filter((folder): folder is Folder => !!folder);

  const results = await mapLimit(valid, 2, (folder) => latestVideos(String(folder.id), !!opts.refresh));
  if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('已取消');

  const videosById = new Map<string, Video[]>();
  let partial = info.partial;
  valid.forEach((folder, index) => {
    videosById.set(String(folder.id), results[index].list);
    if (!results[index].ok) partial = true;
  });

  return {
    sections: buildFavSections(selected, info.list, videosById),
    login: true,
    partial,
    totalFolders: info.list.length,
  };
}

export function clearHomeFavoritesCache(): void {
  folderCache = null;
  videoCache.clear();
}
