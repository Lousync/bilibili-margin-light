/** AI 生成的本地播放列表：只存扩展本地，不写 B 站收藏夹。 */
export interface AiPlaylistItem {
  bvid: string;
  title: string;
  author: string;
  mid: string;
  cover: string;
  duration: number;
  reason?: string;
}
export interface AiPlaylist {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  items: AiPlaylistItem[];
}

const KEY = 'margin:ai-playlists';
const MAX_PLAYLISTS = 30;
const MAX_ITEMS = 200;

const newId = () => `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function cleanItem(raw: unknown): AiPlaylistItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const bvid = typeof item.bvid === 'string' ? item.bvid.trim() : '';
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) return null;
  return {
    bvid,
    title: typeof item.title === 'string' ? item.title.trim().slice(0, 200) : '',
    author: typeof item.author === 'string' ? item.author.trim().slice(0, 80) : '',
    mid: typeof item.mid === 'string' || typeof item.mid === 'number' ? String(item.mid) : '',
    cover: typeof item.cover === 'string' ? item.cover : '',
    duration: Number(item.duration) || 0,
    reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 100) : undefined,
  };
}

export function normalizeAiPlaylists(raw: unknown): AiPlaylist[] {
  if (!Array.isArray(raw)) return [];
  const out: AiPlaylist[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (!value || typeof value !== 'object') continue;
    const row = value as Record<string, unknown>;
    const name = typeof row.name === 'string' ? row.name.trim().slice(0, 30) : '';
    if (!name) continue;
    let id = typeof row.id === 'string' ? row.id.trim().slice(0, 64) : '';
    if (!id) id = newId();
    while (seen.has(id)) id = newId();
    seen.add(id);
    const items: AiPlaylistItem[] = [];
    const bvids = new Set<string>();
    if (Array.isArray(row.items)) {
      for (const entry of row.items) {
        const item = cleanItem(entry);
        if (!item || bvids.has(item.bvid)) continue;
        bvids.add(item.bvid);
        items.push(item);
        if (items.length >= MAX_ITEMS) break;
      }
    }
    out.push({
      id,
      name,
      description: typeof row.description === 'string' ? row.description.trim().slice(0, 200) : '',
      createdAt: Number(row.createdAt) || Date.now(),
      items,
    });
    if (out.length >= MAX_PLAYLISTS) break;
  }
  return out;
}

export async function loadAiPlaylists(): Promise<AiPlaylist[]> {
  const stored = await chrome.storage.local.get(KEY).catch(() => ({})) as Record<string, unknown>;
  return normalizeAiPlaylists(stored[KEY]);
}

export async function saveAiPlaylists(list: AiPlaylist[]): Promise<AiPlaylist[]> {
  const next = normalizeAiPlaylists(list);
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export async function createAiPlaylist(name: string, description: string, items: AiPlaylistItem[]): Promise<AiPlaylist[]> {
  const current = await loadAiPlaylists();
  if (current.length >= MAX_PLAYLISTS) throw new Error('播放列表最多 30 个');
  const playlist: AiPlaylist = {
    id: newId(),
    name: name.trim().slice(0, 30) || 'AI 播放列表',
    description: description.trim().slice(0, 200),
    createdAt: Date.now(),
    items: items.map(cleanItem).filter((item): item is AiPlaylistItem => !!item).slice(0, MAX_ITEMS),
  };
  return saveAiPlaylists([...current, playlist]);
}

export async function renameAiPlaylist(id: string, name: string): Promise<AiPlaylist[]> {
  const current = await loadAiPlaylists();
  return saveAiPlaylists(current.map((playlist) => playlist.id === id
    ? { ...playlist, name: name.trim().slice(0, 30) || playlist.name }
    : playlist));
}

export async function deleteAiPlaylist(id: string): Promise<AiPlaylist[]> {
  return saveAiPlaylists((await loadAiPlaylists()).filter((playlist) => playlist.id !== id));
}

export async function removeAiPlaylistItem(id: string, bvid: string): Promise<AiPlaylist[]> {
  const current = await loadAiPlaylists();
  return saveAiPlaylists(current.map((playlist) => playlist.id === id
    ? { ...playlist, items: playlist.items.filter((item) => item.bvid !== bvid) }
    : playlist));
}
