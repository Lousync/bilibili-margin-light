import type { Settings } from '../../shared/settings';
import { AI_MAX_CANDIDATES, type AiCandidate } from '../../shared/ai';
import { folders, folderVideos } from './fav';
import { followedVideos } from './dyn';
import { historyList } from './history';
import { nav } from './http';

export class AiLoginError extends Error {
  constructor() { super('请先登录 B 站'); }
}

export interface AiContext {
  candidates: AiCandidate[];
  counts: { history: number; favorites: number; following: number };
  partial: boolean;
  total: number;
}

const fromVideo = (video: {
  bvid: string; title: string; author: string; mid: string | number; duration: number;
  cover: string; views?: number;
}, source: string): AiCandidate => ({
  bvid: video.bvid,
  title: video.title,
  author: video.author,
  mid: String(video.mid),
  duration: Number(video.duration) || 0,
  cover: video.cover,
  source,
  views: video.views,
});

/** 从观看历史里提取普通视频；直播、专栏、番剧等跳过。 */
function historyCandidate(url: string, title: string, author: string, mid: string | number, duration: number, cover: string): AiCandidate | null {
  const match = /\/video\/(BV[0-9A-Za-z]{10})/.exec(url);
  if (!match) return null;
  return { bvid: match[1], title, author, mid: String(mid), duration: Number(duration) || 0, cover, source: '历史' };
}

/**
 * 汇总 AI 推荐需要的候选视频。只读取标题、作者、时长、来源等摘要，
 * 不发送 cookie、播放地址或账号 token。
 */
export async function collectAiContext(settings: Settings, signal?: AbortSignal): Promise<AiContext> {
  const info = await nav().catch(() => null);
  if (!info?.isLogin) throw new AiLoginError();

  const candidates: AiCandidate[] = [];
  const seen = new Set<string>();
  const counts = { history: 0, favorites: 0, following: 0 };
  let partial = false;

  const add = (candidate: AiCandidate | null, bucket: keyof typeof counts): boolean => {
    if (!candidate || !/^BV[0-9A-Za-z]{10}$/.test(candidate.bvid)) return false;
    if (seen.has(candidate.bvid)) return false;
    seen.add(candidate.bvid);
    candidates.push(candidate);
    counts[bucket]++;
    return candidates.length >= AI_MAX_CANDIDATES;
  };

  if (settings.aiUseHistory) {
    try {
      let cursor: Awaited<ReturnType<typeof historyList>>['cursor'] = null;
      for (let page = 0; page < 2; page++) {
        signal?.throwIfAborted();
        const result = await historyList('all', cursor);
        for (const item of result.list) {
          if (add(historyCandidate(item.url, item.title, item.author, item.mid, item.duration, item.cover), 'history')) break;
        }
        cursor = result.cursor;
        if (!cursor || candidates.length >= AI_MAX_CANDIDATES) break;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      partial = true;
    }
  }

  if (settings.aiUseFavorites && candidates.length < AI_MAX_CANDIDATES) {
    try {
      const all = await folders();
      if (all === null) throw new AiLoginError();
      const selected = settings.homeFavFolders.length
        ? all.filter((folder) => settings.homeFavFolders.includes(String(folder.id)))
        : all.slice().sort((a, b) => b.count - a.count).slice(0, 3);
      for (const folder of selected.slice(0, 5)) {
        signal?.throwIfAborted();
        try {
          const page = await folderVideos(folder.id, 1);
          for (const video of page.list) {
            if (add(fromVideo(video, `收藏：${folder.title}`), 'favorites')) break;
          }
        } catch {
          partial = true;
        }
        if (candidates.length >= AI_MAX_CANDIDATES) break;
      }
    } catch (error) {
      if (error instanceof AiLoginError) throw error;
      if (signal?.aborted) throw error;
      partial = true;
    }
  }

  if (settings.aiUseFollowing && candidates.length < AI_MAX_CANDIDATES) {
    try {
      let offset = '';
      for (let page = 0; page < 3; page++) {
        signal?.throwIfAborted();
        const result = await followedVideos(offset, signal ?? new AbortController().signal);
        for (const video of result.list) {
          if (add(fromVideo(video, '关注'), 'following')) break;
        }
        if (!result.more || !result.offset || result.offset === offset || candidates.length >= AI_MAX_CANDIDATES) break;
        offset = result.offset;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      partial = true;
    }
  }

  if (!candidates.length) {
    throw new Error('没有可用于推荐的内容；请检查数据来源是否开启，或先看/收藏一些视频。');
  }
  return { candidates: candidates.slice(0, AI_MAX_CANDIDATES), counts, partial, total: candidates.length };
}
