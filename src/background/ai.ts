import { AI_ENDPOINTS, AI_MAX_CANDIDATES, buildAiMessages, type AiCandidate } from '../shared/ai';
import { normalizeAiModel, type AiProvider } from '../shared/settings';

export type AiMessage =
  | { margin: 'ai'; op: 'set-key'; key: string }
  | { margin: 'ai'; op: 'clear-key' }
  | { margin: 'ai'; op: 'key-status' }
  | { margin: 'ai'; op: 'test'; provider: AiProvider; model: string }
  | { margin: 'ai'; op: 'generate'; provider: AiProvider; model: string; candidates: AiCandidate[]; prompt: string };

const AI_KEY = 'margin:ai-key';
const AI_SESSION = 'margin:ai-session';
const MAX_KEY = 500;
const TIMEOUT = 60_000;
/** API key 必须是不含空白的可打印 ASCII；请求头不能带中文/全角字符。 */
const KEY_PATTERN = /^[\x21-\x7E]{8,}$/;
const validKey = (value: unknown): value is string =>
  typeof value === 'string' && KEY_PATTERN.test(value.trim());

/** OpenCode Go 要求稳定的 x-opencode-session；存在本地，扩展重启后继续复用。 */
async function sessionId(): Promise<string> {
  const stored = await chrome.storage.local.get(AI_SESSION).catch(() => ({})) as Record<string, unknown>;
  const saved = typeof stored[AI_SESSION] === 'string' ? stored[AI_SESSION].trim() : '';
  if (saved) return saved;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ [AI_SESSION]: id }).catch(() => {});
  return id;
}

const isProvider = (value: unknown): value is AiProvider =>
  value === 'opencode-go' || value === 'opencode-zen';

const cleanCandidates = (value: unknown): AiCandidate[] => {
  if (!Array.isArray(value)) return [];
  const out: AiCandidate[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const bvid = typeof item.bvid === 'string' ? item.bvid.trim() : '';
    if (!/^BV[0-9A-Za-z]{10}$/.test(bvid) || seen.has(bvid)) continue;
    seen.add(bvid);
    out.push({
      bvid,
      title: typeof item.title === 'string' ? item.title.trim().slice(0, 200) : '',
      author: typeof item.author === 'string' ? item.author.trim().slice(0, 80) : '',
      mid: typeof item.mid === 'string' || typeof item.mid === 'number' ? String(item.mid) : '',
      duration: Number(item.duration) || 0,
      cover: typeof item.cover === 'string' ? item.cover : '',
      source: typeof item.source === 'string' ? item.source.trim().slice(0, 60) : '',
      views: typeof item.views === 'number' ? item.views : undefined,
    });
    if (out.length >= AI_MAX_CANDIDATES) break;
  }
  return out;
};

async function keyStatus(): Promise<{ ok: true; hasKey: boolean; invalidKey: boolean }> {
  const stored = await chrome.storage.local.get(AI_KEY).catch(() => ({})) as Record<string, unknown>;
  const key = stored[AI_KEY];
  return {
    ok: true,
    hasKey: typeof key === 'string' && key.trim().length > 0,
    invalidKey: typeof key === 'string' && key.trim().length > 0 && !validKey(key),
  };
}

async function callModel(opts: {
  provider: AiProvider;
  model: string;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  maxTokens: number;
}): Promise<{ ok: boolean; content?: string; error?: string; status?: number }> {
  const stored = await chrome.storage.local.get(AI_KEY).catch(() => ({})) as Record<string, unknown>;
  const key = typeof stored[AI_KEY] === 'string' ? stored[AI_KEY].trim() : '';
  if (!key) return { ok: false, error: '还没有配置 API key' };
  if (!validKey(key)) return { ok: false, error: '已保存的 API key 含中文、空格或其他非法字符，请在设置里清除后重新粘贴' };
  if (!isProvider(opts.provider)) return { ok: false, error: '不支持的 AI 服务' };

  const session = await sessionId();
  const endpoint = `${AI_ENDPOINTS[opts.provider]}/chat/completions`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'x-opencode-session': session,
      },
      body: JSON.stringify({
        model: normalizeAiModel(opts.model),
        messages: opts.messages,
        temperature: 0.4,
        max_tokens: opts.maxTokens,
      }),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const message = error instanceof Error && error.name === 'TimeoutError'
      ? 'AI 请求超时，请稍后重试'
      : `无法连接 AI 服务：${detail.slice(0, 160)}`;
    return { ok: false, error: message };
  }

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    return { ok: false, error: `AI 服务返回了无法解析的响应（HTTP ${response.status}）`, status: response.status };
  }
  if (!response.ok) {
    const message = data?.error?.message || data?.message || `AI 服务请求失败（HTTP ${response.status}）`;
    return { ok: false, error: String(message).slice(0, 300), status: response.status };
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    return { ok: false, error: 'AI 没有返回内容', status: response.status };
  }
  return { ok: true, content, status: response.status };
}

export async function handleAi(message: AiMessage): Promise<unknown> {
  if (message.op === 'set-key') {
    const key = typeof message.key === 'string' ? message.key.trim() : '';
    if (!key || key.length > MAX_KEY) return { ok: false, error: 'API key 无效' };
    if (!validKey(key)) return { ok: false, error: 'API key 只能包含英文、数字和符号，不能有中文或空格；请只复制 OpenCode 的 key 本身' };
    await chrome.storage.local.set({ [AI_KEY]: key });
    return { ok: true };
  }
  if (message.op === 'clear-key') {
    await chrome.storage.local.remove(AI_KEY);
    return { ok: true };
  }
  if (message.op === 'key-status') return keyStatus();
  if (message.op === 'test') {
    return callModel({
      provider: message.provider,
      model: message.model,
      messages: [{ role: 'user', content: '只回复 OK 两个字母，不要解释。' }],
      maxTokens: 8,
    });
  }
  if (message.op === 'generate') {
    const candidates = cleanCandidates(message.candidates);
    if (!candidates.length) return { ok: false, error: '没有候选视频' };
    return callModel({
      provider: message.provider,
      model: message.model,
      messages: buildAiMessages(candidates, typeof message.prompt === 'string' ? message.prompt : ''),
      maxTokens: 1800,
    });
  }
  return { ok: false, error: '未知的 AI 操作' };
}
