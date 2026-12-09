import type { AiProvider } from './settings';

export const AI_ENDPOINTS: Record<AiProvider, string> = {
  'opencode-go': 'https://opencode.ai/zen/go/v1',
  'opencode-zen': 'https://opencode.ai/zen/v1',
};
export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  'opencode-go': 'OpenCode Go',
  'opencode-zen': 'OpenCode Zen',
};
export const AI_MAX_CANDIDATES = 80;

export interface AiCandidate {
  bvid: string;
  title: string;
  author: string;
  mid: string;
  duration: number;
  cover: string;
  source: string;
  views?: number;
}

export interface AiPick {
  bvid: string;
  reason: string;
}

export interface AiPlaylistSuggestion {
  name: string;
  description: string;
  items: AiPick[];
}

export interface AiPlan {
  summary: string;
  recommendations: AiPick[];
  playlists: AiPlaylistSuggestion[];
}

export class AiPlanError extends Error {
  constructor(message = 'AI 返回的内容无法解析') { super(message); }
}

const SYSTEM_PROMPT = `你是一个 B 站内容策展助手。根据给定的候选视频，为用户生成「今日推荐」和主题播放列表。
规则：
1. 只能使用候选列表里出现的 bvid，绝不能编造视频。
2. 推荐 5-10 个视频，覆盖不同 UP/主题，兼顾用户偏好和时长平衡。
3. 播放列表 2-3 个，每个 3-10 个视频，名字简短具体（如「英语精听 20 分钟」「算法专题」）。
4. 每条推荐给一句不超过 40 字的中文理由。
5. 输出严格 JSON，不要 Markdown、不要解释，格式：
{"summary":"一句话总结","recommendations":[{"bvid":"BV...","reason":"..."}],"playlists":[{"name":"...","description":"...","items":[{"bvid":"BV...","reason":"..."}]}]}`;

export function compactCandidates(candidates: AiCandidate[]): Array<Pick<AiCandidate, 'bvid' | 'title' | 'author' | 'duration' | 'source'>> {
  return candidates.slice(0, AI_MAX_CANDIDATES).map((candidate) => ({
    bvid: candidate.bvid,
    title: candidate.title.slice(0, 100),
    author: candidate.author.slice(0, 60),
    duration: candidate.duration,
    source: candidate.source,
  }));
}

export function buildAiMessages(candidates: AiCandidate[], preference: string): Array<{ role: 'system' | 'user'; content: string }> {
  const user = `用户偏好：${preference.trim().slice(0, 300) || '没有额外偏好，按内容质量和多样性推荐。'}\n候选视频：\n${JSON.stringify(compactCandidates(candidates))}`;
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

function extractJson(text: string): unknown {
  let raw = text.trim();
  if (!raw) throw new AiPlanError('AI 没有返回内容');
  // 兼容 ```json ... ``` 或前后带解释的返回。
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(raw);
  if (fence) raw = fence[1].trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new AiPlanError('AI 返回的内容不是 JSON');
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new AiPlanError('AI 返回的 JSON 格式无效');
  }
}

const asText = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/** 只保留候选里真实存在的 bvid，并去掉重复项。 */
export function parseAiPlan(text: string, candidates: AiCandidate[]): AiPlan {
  const raw = extractJson(text);
  if (!raw || typeof raw !== 'object') throw new AiPlanError();
  const obj = raw as Record<string, unknown>;
  const byBvid = new Map(candidates.map((candidate) => [candidate.bvid, candidate]));
  const pickList = (value: unknown, cap: number): AiPick[] => {
    if (!Array.isArray(value)) return [];
    const out: AiPick[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const bvid = typeof row.bvid === 'string' ? row.bvid.trim() : '';
      if (!byBvid.has(bvid) || seen.has(bvid)) continue;
      seen.add(bvid);
      out.push({ bvid, reason: asText(row.reason, 80)});
      if (out.length >= cap) break;
    }
    return out;
  };

  const recommendations = pickList(obj.recommendations, 12);
  const playlists: AiPlaylistSuggestion[] = [];
  if (Array.isArray(obj.playlists)) {
    for (const item of obj.playlists) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const name = asText(row.name, 30);
      const items = pickList(row.items, 12);
      if (!name || !items.length) continue;
      playlists.push({
        name,
        description: asText(row.description, 120),
        items,
      });
      if (playlists.length >= 3) break;
    }
  }
  if (!recommendations.length && !playlists.length) throw new AiPlanError('AI 没有给出可用的视频');
  return { summary: asText(obj.summary, 160), recommendations, playlists };
}
