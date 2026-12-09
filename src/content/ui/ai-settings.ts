import { AI_PROVIDER_LABELS } from '../../shared/ai';
import { AI_DEFAULT_MODEL, normalizeAiModel, type Settings } from '../../shared/settings';
import { h } from '../dom';
import { row, segmented, toggle } from './controls';

type AiSettingsPatch = Partial<Pick<Settings,
  'aiProvider' | 'aiModel' | 'aiUseHistory' | 'aiUseFavorites' | 'aiUseFollowing' | 'aiConsent'>>;

export interface AiSettings {
  el: HTMLElement;
  sync(s: Settings): void;
}

interface AiSettingsOptions {
  get: () => Settings;
  save: (patch: AiSettingsPatch) => Promise<unknown>;
}

interface AiReply {
  ok?: boolean;
  hasKey?: boolean;
  invalidKey?: boolean;
  error?: string;
}

type KeyState = 'unknown' | 'saved' | 'missing' | 'invalid';

const MODEL_SUGGESTIONS = ['deepseek-v4.1-flash', 'glm-5.3-flash', 'gpt-5.6-luna', 'claude-haiku-5-5', 'qwen3.8-flash'];
let aiListSeq = 0;

/** 只走后台消息；API key 不进入 Settings，也不在 UI 里回显。 */
async function request(message: Record<string, unknown>): Promise<AiReply | null> {
  try {
    return await chrome.runtime.sendMessage(message) as AiReply;
  } catch {
    return null;
  }
}

const errorText = (reply: AiReply | null, fallback: string): string => {
  const message = typeof reply?.error === 'string' ? reply.error.trim() : '';
  return message ? message.slice(0, 200) : fallback;
};

/**
 * 设置页「AI 推荐」：OpenCode 服务、模型、API key 和本机数据来源。
 * key 只保存在 chrome.storage.local（后台管理），这里只显示是否已保存。
 */
export function createAiSettings({ get, save }: AiSettingsOptions): AiSettings {
  let keyState: KeyState = 'unknown';
  let keyRun = 0;
  let busy = false;

  const provider = segmented<Settings['aiProvider']>(
    (['opencode-go', 'opencode-zen'] as const).map((id) => [id, AI_PROVIDER_LABELS[id]]),
    get().aiProvider,
    (value) => { void save({ aiProvider: value }); },
  );

  const modelListId = `ai-model-suggestions-${++aiListSeq}`;
  const modelIn = h('input', {
    type: 'text', class: 'city-in ai-model-in', value: get().aiModel || AI_DEFAULT_MODEL,
    placeholder: AI_DEFAULT_MODEL, 'aria-label': 'AI 模型', spellcheck: 'false', list: modelListId,
  }) as HTMLInputElement;
  const modelList = h('datalist', { id: modelListId },
    ...MODEL_SUGGESTIONS.map((model) => h('option', { value: model })));
  const commitModel = () => {
    const next = normalizeAiModel(modelIn.value);
    modelIn.value = next;
    if (next === get().aiModel) return;
    void save({ aiModel: next }).catch(() => setStatus('模型保存失败，请重试', 'error'));
  };
  modelIn.addEventListener('change', commitModel);
  modelIn.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    commitModel();
    modelIn.blur();
  });

  const keyIn = h('input', {
    type: 'password', class: 'city-in ai-key-in', placeholder: '粘贴 OpenCode API key',
    'aria-label': 'OpenCode API key', autocomplete: 'new-password', spellcheck: 'false',
  }) as HTMLInputElement;
  const keyTag = h('span', { class: 'ai-key-state' }, '读取中…');
  const keyMsg = h('p', { class: 'ai-key-status', role: 'status', 'aria-live': 'polite' });
  const saveBtn = h('button', { type: 'button', class: 'ghost small' }, '保存');
  const clearBtn = h('button', { type: 'button', class: 'ghost small' }, '清除');
  const testBtn = h('button', { type: 'button', class: 'ghost small' }, '测试连接');

  const paintKeyState = () => {
    keyTag.textContent = keyState === 'saved' ? '已保存'
      : keyState === 'missing' ? '未配置'
        : keyState === 'invalid' ? '需重新填写'
          : '读取中…';
    keyTag.toggleAttribute('data-saved', keyState === 'saved');
    keyTag.toggleAttribute('data-invalid', keyState === 'invalid');
    paintActions();
  };
  const setStatus = (text: string, tone: 'muted' | 'ok' | 'error' = 'muted') => {
    keyMsg.textContent = text;
    keyMsg.dataset.tone = tone;
  };
  const setBusy = (value: boolean) => {
    busy = value;
    paintActions();
  };
  const paintActions = () => {
    saveBtn.disabled = busy || !keyIn.value.trim();
    clearBtn.disabled = busy || (keyState !== 'saved' && keyState !== 'invalid');
    testBtn.disabled = busy || keyState === 'invalid';
  };

  const refreshKeyStatus = async () => {
    const run = ++keyRun;
    try {
      const reply = await request({ margin: 'ai', op: 'key-status' });
      if (run !== keyRun) return;
      if (reply?.ok) {
        if (reply.invalidKey) {
          keyState = 'invalid';
          setStatus('已保存的 API key 含有中文、空格或其他非法字符；请清除后只粘贴 OpenCode 的 key 本身。', 'error');
        } else {
          keyState = reply.hasKey ? 'saved' : 'missing';
        }
      } else {
        keyState = 'missing';
      }
      paintKeyState();
    } catch {
      if (run !== keyRun) return;
      keyState = 'missing';
      paintKeyState();
    }
  };

  saveBtn.addEventListener('click', async () => {
    const key = keyIn.value.trim();
    if (!key || busy) return;
    setBusy(true);
    setStatus('正在保存…');
    try {
      const reply = await request({ margin: 'ai', op: 'set-key', key });
      if (reply?.ok) {
        // 本次保存成功后以它为准，丢弃更早发出的 key-status 响应。
        keyRun++;
        keyIn.value = '';
        keyState = 'saved';
        paintKeyState();
        setStatus('已保存', 'ok');
      } else {
        setStatus(`保存失败：${errorText(reply, '请重试')}`, 'error');
      }
    } finally {
      setBusy(false);
    }
  });

  clearBtn.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    setStatus('正在清除…');
    try {
      const reply = await request({ margin: 'ai', op: 'clear-key' });
      if (reply?.ok) {
        keyRun++;
        keyState = 'missing';
        paintKeyState();
        setStatus('已清除', 'muted');
      } else {
        setStatus(`清除失败：${errorText(reply, '请重试')}`, 'error');
      }
    } finally {
      setBusy(false);
    }
  });

  testBtn.addEventListener('click', async () => {
    if (busy) return;
    if (keyState === 'unknown') {
      setStatus('正在读取 API key 状态，请稍候', 'muted');
      void refreshKeyStatus();
      return;
    }
    if (keyState === 'missing') {
      setStatus('请先保存 API key，再测试连接', 'error');
      keyIn.focus();
      return;
    }
    const selected = provider.querySelector<HTMLElement>('[aria-checked="true"]')?.dataset.v;
    const providerValue: Settings['aiProvider'] = selected === 'opencode-zen' ? 'opencode-zen' : selected === 'opencode-go' ? 'opencode-go' : get().aiProvider;
    const modelValue = normalizeAiModel(modelIn.value);
    setBusy(true);
    setStatus('正在测试连接…');
    try {
      const reply = await request({
        margin: 'ai', op: 'test', provider: providerValue, model: modelValue,
      });
      if (reply?.ok) setStatus('连接成功，模型可用', 'ok');
      else setStatus(`连接失败：${errorText(reply, '请检查 API key、模型和网络')}`, 'error');
    } finally {
      setBusy(false);
    }
  });

  keyIn.addEventListener('input', paintActions);
  keyIn.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (keyIn.value.trim()) saveBtn.click();
  });

  const historyT = toggle(get().aiUseHistory, '观看历史', (value) => { void save({ aiUseHistory: value }); });
  const favoritesT = toggle(get().aiUseFavorites, '收藏夹', (value) => { void save({ aiUseFavorites: value }); });
  const followingT = toggle(get().aiUseFollowing, '关注动态', (value) => { void save({ aiUseFollowing: value }); });
  const consentT = toggle(get().aiConsent, '允许把上述摘要发送到 AI 服务', (value) => { void save({ aiConsent: value }); });

  const providerRow = row('服务提供方', 'OpenCode Go / Zen 使用 OpenAI 兼容接口', provider);
  const modelRow = row('模型', `默认 ${AI_DEFAULT_MODEL}；填写 OpenCode 支持的模型名`, modelIn);
  const keyBlock = h('div', { class: 'block ai-key' },
    h('div', { class: 'row-label' },
      h('span', {}, 'API key'),
      h('small', {}, '只保存在本机扩展存储，不随设置导出，也不会显示出来')),
    h('div', { class: 'ai-key-row' }, keyIn, saveBtn, clearBtn, testBtn),
    h('div', { class: 'ai-key-foot' }, keyTag, keyMsg));
  const historyRow = row('观看历史', '最近观看视频的标题、作者、时长等摘要', historyT);
  const favoritesRow = row('收藏夹', '收藏夹里视频的标题、作者、时长等摘要', favoritesT);
  const followingRow = row('关注动态', '关注 UP 近期动态的标题、作者、时长等摘要', followingT);
  const consentRow = row('允许把上述摘要发送到 AI 服务', '默认关闭；同意前不会把任何摘要发给 AI 服务', consentT);
  providerRow.dataset.ai = 'provider';
  modelRow.dataset.ai = 'model';
  historyRow.dataset.ai = 'history';
  favoritesRow.dataset.ai = 'favorites';
  followingRow.dataset.ai = 'following';
  consentRow.dataset.ai = 'consent';

  const el = h('div', { class: 'ai-settings' },
    providerRow,
    modelRow,
    modelList,
    keyBlock,
    h('h4', { class: 'stg-sub' }, '数据来源'),
    h('p', { class: 'stg-note ai-note' }, 'AI 只会收到视频标题、作者、时长等摘要；不会发送 Cookie、账号或登录凭证。'),
    historyRow,
    favoritesRow,
    followingRow,
    consentRow);

  paintKeyState();
  setStatus('API key 只保存在本机。', 'muted');
  void refreshKeyStatus();

  return {
    el,
    sync(s) {
      provider.set(s.aiProvider);
      if (!modelIn.matches(':focus')) modelIn.value = s.aiModel;
      historyT.setAttribute('aria-checked', String(s.aiUseHistory));
      favoritesT.setAttribute('aria-checked', String(s.aiUseFavorites));
      followingT.setAttribute('aria-checked', String(s.aiUseFollowing));
      consentT.setAttribute('aria-checked', String(s.aiConsent));
      paintKeyState();
      if (keyState === 'unknown' && !busy) void refreshKeyStatus();
    },
  };
}
