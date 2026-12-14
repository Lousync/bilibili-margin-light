import { BATCH_DEFAULT, clampBatchSize } from './batch';
import { isGlassPreset, type GlassPreset } from './glass';
import { clampWallpaperBlur, clampWallpaperRate, isWallpaperFit, isWallpaperRotate, type WallpaperFit, type WallpaperRotate } from './wallpaper';

export type Theme = 'auto' | 'light' | 'dark';
export type ClassicSource = 'follow' | 'like' | 'coin' | 'fav';
export const CLASSIC_SOURCES: readonly ClassicSource[] = ['follow', 'like', 'coin', 'fav'];

export function normalizeClassicSources(value: unknown): ClassicSource[] {
  const active = Array.isArray(value) ? CLASSIC_SOURCES.filter(source => value.includes(source)) : [];
  return active.length ? active : [...CLASSIC_SOURCES];
}

export type AiProvider = 'opencode-go' | 'opencode-zen';
export const AI_PROVIDERS: readonly AiProvider[] = ['opencode-go', 'opencode-zen'];
export const AI_DEFAULT_MODEL = 'deepseek-v4.1-flash';
export function normalizeAiModel(value: unknown): string {
  const model = typeof value === 'string' ? value.trim().slice(0, 80) : '';
  return /^[A-Za-z0-9._:/-]{1,80}$/.test(model) ? model : AI_DEFAULT_MODEL;
}

/** 首页手动分组：一组关注 UP 的合集，每组在首页显示成一行卡片 */
export interface HomeGroup { id: string; name: string; mids: string[] }
export type HomeTab = 'groups' | 'fav' | 'topics' | 'ai' | 'classic';
export function normalizeHomeTab(value: unknown): HomeTab {
  return value === 'classic' || value === 'fav' || value === 'topics' || value === 'ai' ? value : 'groups';
}
export const HOME_GROUP_SIZES = [4, 6, 8, 12] as const;
export type HomeGroupSize = typeof HOME_GROUP_SIZES[number];
const HOME_GROUP_LIMIT = 30;
const HOME_GROUP_MIDS_LIMIT = 500;

export function newHomeGroupId(): string {
  return `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeHomeGroupSize(value: unknown): HomeGroupSize {
  return value === 4 || value === 6 || value === 8 || value === 12 ? value : 8;
}

/** 只保留可用的分组结构；缺失/重复的 id 会生成稳定的本地 id。 */
export function normalizeHomeGroups(value: unknown): HomeGroup[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: HomeGroup[] = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 24) : '';
    if (!name) continue;
    let id = typeof r.id === 'string' ? r.id.trim().slice(0, 64) : '';
    if (!id) id = `g-${index + 1}`;
    while (seen.has(id)) id = `${id}-${seen.size + 1}`;
    const mids = Array.isArray(r.mids)
      ? [...new Set(r.mids.map(m => String(m).trim()).filter(m => /^[1-9]\d{0,19}$/.test(m)))].slice(0, HOME_GROUP_MIDS_LIMIT)
      : [];
    seen.add(id);
    out.push({ id, name, mids });
    if (out.length >= HOME_GROUP_LIMIT) break;
  }
  return out;
}

/** 首页主题来源：B 站合集 / 系列按集数顺序，单集只显示一个视频。 */
export type HomeTopicSourceKind = 'season' | 'series' | 'video';
export interface HomeTopicSource {
  /** 本地来源 id，用于排序和删除 */
  id: string;
  kind: HomeTopicSourceKind;
  /** 合集/系列的 UP mid；单集为作者 mid（可为空） */
  mid: string;
  /** season_id / series_id / bvid */
  sid: string;
  name: string;
  cover: string;
  /** 合集总集数；单集固定 1 */
  total: number;
}
/** 首页主题：多个课程合集、系列或单集聚成一个学习主题 */
export interface HomeTopic {
  id: string;
  name: string;
  sources: HomeTopicSource[];
}
export const HOME_TOPIC_LIMIT = 20;
export const HOME_TOPIC_SOURCES_LIMIT = 30;

export function newHomeTopicId(): string {
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function newHomeTopicSourceId(): string {
  return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function topicCover(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().slice(0, 500) : '';
  if (!raw) return '';
  if (raw.startsWith('//')) return `https:${raw}`;
  if (/^http:\/\//i.test(raw)) return `https://${raw.slice(7)}`;
  return /^https:\/\//i.test(raw) ? raw : '';
}

function normalizeTopicSource(raw: unknown, fallbackId: string): HomeTopicSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const kind = r.kind === 'season' || r.kind === 'series' || r.kind === 'video' ? r.kind : null;
  if (!kind) return null;
  const mid = typeof r.mid === 'string' || typeof r.mid === 'number' ? String(r.mid).trim() : '';
  let sid = typeof r.sid === 'string' ? r.sid.trim() : '';
  if (kind === 'video') {
    if (!/^BV[0-9A-Za-z]{10}$/.test(sid)) return null;
  } else if (!/^[1-9]\d{0,19}$/.test(sid) || !/^[1-9]\d{0,19}$/.test(mid)) {
    return null;
  }
  if (kind === 'video') sid = sid.replace(/^bv/i, 'BV');
  let id = typeof r.id === 'string' ? r.id.trim().slice(0, 64) : '';
  if (!id) id = fallbackId;
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 120) : '';
  const total = kind === 'video' ? 1 : Math.max(0, Math.min(100000, Math.floor(Number(r.total) || 0)));
  return {
    id,
    kind,
    mid: kind === 'video' && !/^[1-9]\d{0,19}$/.test(mid) ? '' : mid,
    sid,
    name: name || (kind === 'video' ? '单集视频' : kind === 'series' ? '系列' : '合集'),
    cover: topicCover(r.cover),
    total,
  };
}

/** 只保留可用的主题结构；缺失/重复的 id 会生成稳定的本地 id。 */
export function normalizeHomeTopics(value: unknown): HomeTopic[] {
  if (!Array.isArray(value)) return [];
  const seenTopics = new Set<string>();
  const out: HomeTopic[] = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 24) : '';
    if (!name) continue;
    let id = typeof r.id === 'string' ? r.id.trim().slice(0, 64) : '';
    if (!id) id = `t-${index + 1}`;
    while (seenTopics.has(id)) id = `${id}-${seenTopics.size + 1}`;
    seenTopics.add(id);

    const sources: HomeTopicSource[] = [];
    const seenSources = new Set<string>();
    const sourceIds = new Set<string>();
    if (Array.isArray(r.sources)) {
      for (const [sourceIndex, entry] of r.sources.entries()) {
        const source = normalizeTopicSource(entry, `s-${sourceIndex + 1}`);
        if (!source) continue;
        const key = `${source.kind}:${source.mid}:${source.sid}`;
        if (seenSources.has(key)) continue;
        seenSources.add(key);
        const baseId = source.id;
        let sourceId = baseId;
        let suffix = 1;
        while (sourceIds.has(sourceId)) sourceId = `${baseId}-${++suffix}`;
        sourceIds.add(sourceId);
        source.id = sourceId;
        sources.push(source);
        if (sources.length >= HOME_TOPIC_SOURCES_LIMIT) break;
      }
    }
    out.push({ id, name, sources });
    if (out.length >= HOME_TOPIC_LIMIT) break;
  }
  return out;
}

/** 首页要显示的收藏夹 id；顺序就是首页区块顺序。 */
export function normalizeHomeFavFolders(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    const id = String(raw).trim();
    if (/^[1-9]\d{0,19}$/.test(id) && !out.includes(id)) out.push(id);
    if (out.length >= 50) break;
  }
  return out;
}

export const REDESIGN_PAGES = ['home', 'feed', 'live', 'watch'] as const;
export type RedesignPage = typeof REDESIGN_PAGES[number];
export const REDESIGN_LABELS: Record<RedesignPage, string> = { home: '首页', feed: '动态', live: '直播', watch: '播放页' };
export type ShaderId = 'aurora' | 'silk' | 'mesh' | 'grain' | 'ice' | 'veil' | 'smoke' | 'neuro' | 'flow' | 'rays' | 'blend' | 'flux' | 'gate';
export type BgMode = 'random' | 'fixed' | 'image' | 'wallpaper' | 'off';

/** 首页可以隐藏的部件（v0.43）：首页顶部的搜索框、日期栏、换一批按钮，以及卡片上的各项信息 */
export type HomeBit = 'search' | 'date' | 'refresh' | 'author' | 'views' | 'danmaku' | 'ago' | 'dur' | 'reason' | 'modalPlay';
export const HOME_BITS: HomeBit[] = ['search', 'date', 'refresh', 'author', 'views', 'danmaku', 'ago', 'dur', 'reason', 'modalPlay'];

/** 首页可排序的板块（v0.47）：搜索区、足迹+天气、分类栏、视频流、页脚 */
export type HomeSection = 'hero' | 'dash' | 'toolbar' | 'feed' | 'footer';
export const HOME_SECTIONS: HomeSection[] = ['hero', 'dash', 'toolbar', 'feed', 'footer'];
export const HOME_SECTION_NAMES: Record<HomeSection, string> = {
  hero: '搜索区',
  dash: '足迹与天气',
  toolbar: '分类栏',
  feed: '视频列表',
  footer: '页脚',
};

/**
 * 更新提醒的检查周期（小时）：0 = 不检查。默认关闭。
 * Chrome 的 alarms 最短 30 分钟，这里最小给到 1 小时，避免频繁打扰和触发 GitHub 限流。
 */
export const UPDATE_INTERVALS = [0, 1, 6, 12, 24, 72, 168] as const;
export const UPDATE_INTERVAL_DEFAULT = 0;

export interface Filters {
  /** 标题关键词；写成 /正则/ 时按正则匹配 */
  keywords: string[];
  /** UP 主昵称或 MID */
  ups: string[];
  minViews: number;
  /** 秒 */
  minDuration: number;
}

export interface Background {
  mode: BgMode;
  shader: ShaderId;
  /** 0–1 */
  intensity: number;
  /** 随机模式只在这些里面挑（v0.48，评论区 K-aloy：有些样式太花，想禁掉一部分）；空 = 全部 */
  pool?: ShaderId[];
  /** 当前动态壁纸 ID（存储在扩展源 IndexedDB）；空串表示自动取壁纸库首张 */
  wallpaperId?: string;
  /** 背景模糊度（px）：0–24，作用于动态壁纸与自定义图片 */
  blur?: number;
  /** 动态壁纸画面适配：cover 铺满裁切 / contain 完整显示 */
  fit?: WallpaperFit;
  /** 动态壁纸播放倍速：0.5 / 0.75 / 1 / 1.25 / 1.5 */
  rate?: number;
  /** 多壁纸轮播策略：off 关闭 / visit 每次进页随机 / 5m / 15m / 30m */
  rotate?: WallpaperRotate;
}

export interface Settings {
  enabled: boolean;
  theme: Theme;
  accent: 'classic' | 'blue' | 'pink' | 'wallpaper';
  glass: 'soft' | 'liquid' | 'flat';
  /** 液态玻璃光学预设（仅 glass === 'liquid' 时生效）：Apple 极清 / 强折射棱镜 / 轻磨砂水滴 */
  glassPreset: GlassPreset;
  hoverPreview: boolean;
  /** 重新设计视频播放页（保留 B 站原生播放器与评论） */
  watch: boolean;
  /** 单独保留原站外观的页面；空列表保持原有行为。 */
  pageOff: RedesignPage[];
  /** 首页开场动画（每次打开浏览器后首次进入首页播放一次） */
  intro: boolean;
  /** YouTube 风格首页（可选，默认关）：只借布局结构，配色和主题不变；只影响首页 */
  /** 首页顶部「B 站足迹」热力图（关掉只是不显示，后台照样记录） */
  footprint: boolean;
  /** 首页顶部天气卡（关掉就不请求天气和定位） */
  weather: boolean;
  /** 可选的天气、社区跳过与更新查询需要主动允许。 */
  privacyExternal: boolean;
  /** 更新提醒的检查周期（小时）：0 = 不检查，默认关闭。 */
  updateInterval: number;
  /** 最近搜索只保存在扩展存储，最多 8 条、保留 30 天。 */
  searchHistory: boolean;
  /** 点收藏夹直接展开全部视频（关掉时先扇形弹出最近 4 个） */
  favDirect: boolean;
  favColumns: 2 | 3 | 4;
  /** 播放页打开后自动进入网页全屏 */
  autoWeb: boolean;
  /** 网页全屏时可以往下滚动看评论（播放器跟着滚走） */
  webScroll: boolean;
  /** 播放页向下滚动时自动隐藏固定顶栏，上滚或移到顶部边缘时恢复（#258） */
  watchHeaderHide: boolean;
  /** 播放页 HD 分栏布局：左栏大屏播放、右栏独立滚动查看评论或推荐 */
  watchHdLayout: boolean;
  /** HD 分栏右侧栏宽度（px）：360 / 400 / 440 */
  watchHdWidth: 360 | 400 | 440;
  /** HD 分栏右侧默认显示：评论 / 相关推荐 */
  watchHdTab: 'comments' | 'recommend';
  headerStatic: boolean;
  /** v0.49：播放页 X / C 减速加速 0.1×、Z 在当前倍速与 1× 之间切换（B 站评论建议） */
  speedKeys: boolean;
  /** v0.49：楼中楼按回复关系缩进成对话树（参考 BewlyCat，B 站评论建议） */
  replyTree: boolean;
  /** 首页每行几个视频：0 = 按窗口宽度自动，4 / 5 = 固定 */
  cols: 0 | 4 | 5 | 6;
  /** 首页默认分区；rcmd / popular / following 是旧值，读取时统一归一为 groups */
  homeDefaultTab: 'rcmd' | 'popular' | 'following' | HomeTab;
  classicSources: ClassicSource[];
  /** 首页手动分组；空数组时首页回退成全部关注 */
  homeGroups: HomeGroup[];
  /** 首页主题分组：课程合集、系列或单集组成的主题 */
  homeTopics: HomeTopic[];
  /** 每个分组默认显示几张卡片 */
  homeGroupSize: HomeGroupSize;
  /** 未归入任何分组的关注 UP 单独成区 */
  homeGroupUngrouped: boolean;
  /** 首页「收藏夹」标签要显示的收藏夹 id；空 = 还没选择 */
  homeFavFolders: string[];
  /** AI 推荐使用的 OpenAI 兼容端点：OpenCode Go / Zen */
  aiProvider: AiProvider;
  /** 模型名，例如 deepseek-v4.1-flash */
  aiModel: string;
  /** 允许把观看历史摘要发给 AI 服务 */
  aiUseHistory: boolean;
  /** 允许把收藏夹摘要发给 AI 服务 */
  aiUseFavorites: boolean;
  /** 允许把关注动态摘要发给 AI 服务 */
  aiUseFollowing: boolean;
  /** 首次使用前明确同意把以上摘要发送到 AI 服务 */
  aiConsent: boolean;
  homeWidth: 'current' | 'compact' | 'fluid';
  /** 点击当前分类标签刷新列表 */
  tabRefresh: boolean;
  /** 推荐批次导航：每次「换一批」只加载一页，按每批视频数切窗，底部左右箭头翻批 */
  batchNav: boolean;
  /** 每批视频数 */
  batchSize: number;
  /** 按网格列数显示两行 */
  batchAutoSize: boolean;
  /** 批次条中间的刷新按钮；关闭后只剩左右箭头 */
  batchRefresh: boolean;
  /** 每次加载或换一批后预载下一轮；关闭则到末批点右箭头才请求 */
  batchPrefetch: boolean;
  /** 首页隐藏的部件；空 = 全部显示 */
  homeHide: HomeBit[];
  /** 标题字体（v0.46，B 站评论建议）：衬线 = 宋体系，无衬线 = 黑体系 */
  titleFont: 'serif' | 'sans';
  /** 数字、时间、UID 这些小字用等宽字体（v0.47，评论区：关掉宋体和 mono 少点 AI 味）；关掉后跟正文字体一致 */
  monoNum: boolean;
  /** 顶栏入口（v0.47.1，评论区：想隐藏分区、大会员这些、调顺序）：隐藏的入口名；B 站入口的顺序 */
  headHide: string[];
  headOrder: string[];
  headLabels: boolean;
  courseEnabled: boolean;
  feedLayout: 'classic' | 'sidebar';
  /** 动态正文字号（px，#272）：14 / 16 默认 / 18 / 20 */
  dynamicSize: 14 | 16 | 18 | 20;
  /** 动态页自动刷新：停在顶部时发现新动态自动刷新（关闭时仅显示顶部新动态提示胶囊） */
  feedAutoRefresh: boolean;
  /** 内容缩放（v0.47.1，评论区：字有点小）：首页和接管页正文区整体放大，100 / 110 / 120 */
  zoom: 100 | 110 | 120;
  /** Ctrl+K 打开命令面板（v0.47.2，评论区：和浏览器 / 其他扩展的 Ctrl+K 冲突时可以关掉，/ 键仍可用） */
  cmdK: boolean;
  /** 视频 CDN 节点（v0.47.2，评论区：想像 bilisail 那样选节点）：'' = B 站默认 */
  cdn: string;
  /** 自定义正文字体（v0.47）：填本机已装的字体名，比如「微软雅黑」「HarmonyOS Sans SC」；空 = 映间默认 */
  bodyFont: string;
  /** 账号卡片可以拖拽甩动（v0.46）：关掉后卡片固定挂着，只能点击翻面 */
  idDrag: boolean;
  /** 动态页左侧关注列表，顶部头像条独立保留 */
  feedFollowList: boolean;
  /** 低配设备减少动画（v0.47）：暂停背景/天气/悬停动画并压缩过渡 */
  reduceMotion: boolean;
  /** 控件动画；独立于背景和天气的动态效果 */
  uiEffects: boolean;
  /** 搜索框展开成命令面板的动画速度（%）：50–200，100 = 默认 */
  paletteSpeed: number;
  searchStyle: 'classic' | 'new';
  /** 热搜已移除：始终为 true；保留字段用于兼容旧配置和读取方 */
  hideHotSearch: boolean;
  /** 有 B 站播放器时自动进入宽屏（v0.47），番剧、列表等页面同样生效 */
  wide: boolean;
  /** 播放器独立圆角，关闭时不影响页面卡片 */
  playerCorners: boolean;
  /** RTX 视频增强直通兼容：关闭播放器圆角裁剪与叠加层滤镜，确保视频直通 Windows DirectComposition 硬件叠加层 */
  rtxCompat: boolean;
  /** 播放页 SDR 转 HDR 增强（默认关闭，可用播放器 HDR 按钮或 Alt+H 一键开关） */
  hdrEnhance: boolean;
  /** SDR 转 HDR 增强强度 */
  hdrStrength: 'soft' | 'standard' | 'vivid';
  /** 连播方式扩展：按合集/分P/番剧/推荐分别控制连播；默认关闭，开启后才接管 */
  autoplayExt: boolean;
  /** 隐藏广告与推广（v0.47），默认开启；只做展示层过滤 */
  hideAds: boolean;
  /** 自动跳过视频中明确标注的广告章节，默认关闭。 */
  sponsorSkip: boolean;
  /** 弹幕中的空降时间建议，默认关闭；用户点击后跳转，可撤销 */
  danmakuJump: boolean;
  /** 默认关闭，点击带时间点的弹幕跳转，可撤销；只在本机解析 */
  danmakuAirborne: boolean;
  /** 顶栏消息未读轮询与消息角标（v0.47）；动态角标不受影响 */
  msgRemind: boolean;
  /** 顶栏动态悬停菜单仅显示视频，默认显示全部动态。 */
  dynamicVideoOnly: boolean;
  /** 首页板块顺序（v0.47） */
  homeOrder: HomeSection[];
  /** App 推荐流（v0.48 实验，默认关）：首页「推荐」改走手机 App 的推荐接口，扫码授权后与手机同一套个性化推荐 */
  appFeed: boolean;
  /** X 式重排（v0.48 实验，默认关）：按本机算的偏好给推荐重新排序，混入关注新稿，看过的不再出现 */
  rerank: boolean;
  /** 圆角强度（v0.50，B 站评论建议）：0 直角 / 50 小 / 100 默认 / 150 大；构建时所有 px 圆角乘 --margin-rk */
  radius: 0 | 50 | 100 | 150;
  /** 评论正文字号（v0.50，B 站评论：评论字太小）：14 默认 / 15 / 16 / 17 */
  commentSize: 14 | 15 | 16 | 17;
  /** 顶栏图标悬停展开文字（v0.50，B 站评论：想要悬停不展开）；关掉后只在点选时展开 */
  headHover: boolean;
  filters: Filters;
  bg: Background;
}

/** 保留用户顺序，去掉不认识的项，再把缺失的板块按默认顺序补回末尾 */
export function normalizeHomeOrder(value: unknown): HomeSection[] {
  const out: HomeSection[] = [];
  const add = (v: unknown) => {
    if (typeof v !== 'string') return;
    const s = v as HomeSection;
    if (HOME_SECTIONS.includes(s) && !out.includes(s)) out.push(s);
  };
  if (Array.isArray(value)) value.forEach(add);
  HOME_SECTIONS.forEach(add);
  return out;
}

export const DEFAULTS: Settings = {
  enabled: true,
  theme: 'auto',
  accent: 'classic',
  glass: 'soft',
  glassPreset: 'clear',
  hoverPreview: true,
  watch: true,
  pageOff: [],
  intro: true,
  footprint: true,
  weather: true,
  privacyExternal: false,
  updateInterval: UPDATE_INTERVAL_DEFAULT,
  searchHistory: false,
  favDirect: true,
  favColumns: 3,
  autoWeb: false,
  webScroll: true,
  watchHeaderHide: false,
  watchHdLayout: false,
  watchHdWidth: 400,
  watchHdTab: 'comments',
  headerStatic: false,
  speedKeys: true,
  replyTree: true,
  cols: 0,
  homeDefaultTab: 'groups',
  classicSources: [...CLASSIC_SOURCES],
  homeGroups: [],
  homeTopics: [],
  homeGroupSize: 8,
  homeGroupUngrouped: true,
  homeFavFolders: [],
  aiProvider: 'opencode-go',
  aiModel: AI_DEFAULT_MODEL,
  aiUseHistory: true,
  aiUseFavorites: true,
  aiUseFollowing: true,
  aiConsent: false,
  homeWidth: 'current',
  tabRefresh: false,
  batchNav: false,
  batchSize: BATCH_DEFAULT,
  batchAutoSize: true,
  batchRefresh: true,
  batchPrefetch: false,
  homeHide: [],
  titleFont: 'serif',
  monoNum: true,
  headHide: [],
  headOrder: [],
  courseEnabled: false,
  headLabels: false,
  feedLayout: 'classic',
  dynamicSize: 16,
  feedAutoRefresh: false,
  zoom: 100,
  cmdK: true,
  cdn: '',
  bodyFont: '',
  idDrag: false,
  feedFollowList: true,
  reduceMotion: false,
  uiEffects: true,
  paletteSpeed: 100,
  searchStyle: 'classic',
  hideHotSearch: true,
  wide: false,
  playerCorners: true,
  rtxCompat: false,
  hdrEnhance: false,
  hdrStrength: 'standard',
  autoplayExt: false,
  hideAds: true,
  sponsorSkip: false,
  danmakuJump: false,
  danmakuAirborne: false,
  msgRemind: true,
  dynamicVideoOnly: false,
  homeOrder: [...HOME_SECTIONS],
  appFeed: false,
  rerank: false,
  radius: 100,
  commentSize: 14,
  headHover: true,
  filters: { keywords: [], ups: [], minViews: 0, minDuration: 0 },
  bg: { mode: 'random', shader: 'aurora', intensity: 0.6, wallpaperId: '', blur: 0, fit: 'cover', rate: 1, rotate: 'off' },
};

/** 字体名只留字母、数字、中日韩文字、空格和 - _ .，最长 64 个字：会拼进 CSS font-family，不能带引号分号 */
export function cleanFont(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 64) : '';
}

/** 命令面板动画速度（%）限定在 50–200，超出范围或不是数字时回默认 100 */
export function clampPaletteSpeed(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(200, Math.max(50, Math.round(v))) : 100;
}

/** 只接受 bilivideo / akamaized / hdslb 的主机名，防止把视频流导到别处 */
export function cleanHost(v: unknown): string {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(bilivideo\.com|bilivideo\.cn|akamaized\.net)$/.test(s) ? s : '';
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length <= 16))].slice(0, 20) : [];
}

/** 设置在 chrome.storage.local 里的键；其他模块一律 import，不要手写字面量 */
export const SETTINGS_KEY = 'margin:settings';
export const BG_IMAGE_KEY = 'margin:bg-image';

function merge(raw: (Partial<Settings> & { autoUpdate?: unknown; palette?: unknown }) | undefined): Settings {
  const { autoUpdate: _legacy, palette: _palette, ...r } = raw ?? {};
  return {
    ...DEFAULTS,
    ...r,
    pageOff: Array.isArray(r.pageOff) ? REDESIGN_PAGES.filter(p => r.pageOff!.includes(p)) : [],
    filters: { ...DEFAULTS.filters, ...(r.filters ?? {}) },
    bg: {
      ...DEFAULTS.bg,
      ...(r.bg ?? {}),
      wallpaperId: typeof r.bg?.wallpaperId === 'string' ? r.bg.wallpaperId.slice(0, 120) : '',
      blur: clampWallpaperBlur(r.bg?.blur),
      fit: isWallpaperFit(r.bg?.fit) ? r.bg.fit : 'cover',
      rate: clampWallpaperRate(r.bg?.rate),
      rotate: isWallpaperRotate(r.bg?.rotate) ? r.bg.rotate : 'off',
    },
    homeHide: Array.isArray(r.homeHide) ? HOME_BITS.filter((b) => r.homeHide!.includes(b)) : [],
    titleFont: r.titleFont === 'sans' ? 'sans' : 'serif',
    theme: r.theme === 'light' || r.theme === 'dark' ? r.theme : 'auto',
    accent: r.accent === 'blue' || r.accent === 'pink' || r.accent === 'wallpaper' ? r.accent : 'classic',
    glass: r.glass === 'liquid' || r.glass === 'flat' ? r.glass : 'soft',
    glassPreset: isGlassPreset(r.glassPreset) ? r.glassPreset : 'clear',
    favColumns: r.favColumns === 2 || r.favColumns === 4 ? r.favColumns : 3,
    monoNum: r.monoNum !== false,
    headHide: strList(r.headHide),
    headOrder: strList(r.headOrder),
    headLabels: r.headLabels === true,
    courseEnabled: r.courseEnabled === true,
    feedLayout: r.feedLayout === 'sidebar' ? 'sidebar' : 'classic',
    dynamicSize: r.dynamicSize === 14 || r.dynamicSize === 18 || r.dynamicSize === 20 ? r.dynamicSize : 16,
    feedAutoRefresh: r.feedAutoRefresh === true,
    zoom: r.zoom === 110 || r.zoom === 120 ? r.zoom : 100,
    homeDefaultTab: normalizeHomeTab(r.homeDefaultTab),
    classicSources: normalizeClassicSources(r.classicSources),
    homeGroups: normalizeHomeGroups(r.homeGroups),
    homeTopics: normalizeHomeTopics(r.homeTopics),
    homeGroupSize: normalizeHomeGroupSize(r.homeGroupSize),
    homeGroupUngrouped: r.homeGroupUngrouped !== false,
    homeFavFolders: normalizeHomeFavFolders(r.homeFavFolders),
    aiProvider: r.aiProvider === 'opencode-zen' ? 'opencode-zen' : 'opencode-go',
    aiModel: normalizeAiModel(r.aiModel),
    aiUseHistory: r.aiUseHistory !== false,
    aiUseFavorites: r.aiUseFavorites !== false,
    aiUseFollowing: r.aiUseFollowing !== false,
    aiConsent: r.aiConsent === true,
    homeWidth: r.homeWidth === 'compact' || r.homeWidth === 'fluid' ? r.homeWidth : 'current',
    tabRefresh: r.tabRefresh === true,
    batchNav: r.batchNav === true,
    batchSize: clampBatchSize(r.batchSize),
    batchAutoSize: typeof r.batchAutoSize === 'boolean' ? r.batchAutoSize : clampBatchSize(r.batchSize) === BATCH_DEFAULT,
    batchRefresh: r.batchRefresh !== false,
    batchPrefetch: r.batchPrefetch === true,
    cmdK: r.cmdK !== false,
    cdn: cleanHost(r.cdn),
    bodyFont: cleanFont(r.bodyFont),
    idDrag: r.idDrag === true,
    feedFollowList: r.feedFollowList !== false,
    reduceMotion: r.reduceMotion === true,
    uiEffects: r.uiEffects !== false,
    paletteSpeed: clampPaletteSpeed(r.paletteSpeed),
    searchStyle: r.searchStyle === 'new' ? 'new' : 'classic',
    hideHotSearch: true,
    wide: r.wide === true,
    watchHeaderHide: r.watchHeaderHide === true,
    watchHdLayout: r.watchHdLayout === true,
    watchHdWidth: r.watchHdWidth === 360 || r.watchHdWidth === 440 ? r.watchHdWidth : 400,
    watchHdTab: r.watchHdTab === 'recommend' ? 'recommend' : 'comments',
    headerStatic: r.headerStatic === true,
    playerCorners: r.playerCorners !== false,
    rtxCompat: r.rtxCompat === true,
    hdrEnhance: r.hdrEnhance === true,
    hdrStrength: r.hdrStrength === 'soft' || r.hdrStrength === 'vivid' ? r.hdrStrength : 'standard',
    autoplayExt: r.autoplayExt === true,
    hideAds: r.hideAds !== false,
    sponsorSkip: r.sponsorSkip === true,
    privacyExternal: r.privacyExternal === true,
    updateInterval: typeof r.updateInterval === 'number' && (UPDATE_INTERVALS as readonly number[]).includes(r.updateInterval) ? r.updateInterval : UPDATE_INTERVAL_DEFAULT,
    searchHistory: r.searchHistory === true,
    danmakuJump: r.danmakuJump === true,
    danmakuAirborne: r.danmakuAirborne === true,
    msgRemind: r.msgRemind !== false,
    dynamicVideoOnly: r.dynamicVideoOnly === true,
    homeOrder: normalizeHomeOrder(r.homeOrder),
    appFeed: r.appFeed === true,
    rerank: r.rerank === true,
    radius: r.radius === 0 || r.radius === 50 || r.radius === 150 ? r.radius : 100,
    commentSize: r.commentSize === 15 || r.commentSize === 16 || r.commentSize === 17 ? r.commentSize : 14,
    headHover: r.headHover !== false,
  };
}

export async function loadSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  return merge(r[SETTINGS_KEY] as Partial<Settings> | undefined);
}

export function redesignEnabled(s: Settings, page?: RedesignPage): boolean {
  return s.enabled && (page === 'home' || s.watch) && (!page || !s.pageOff.includes(page));
}

type SettingsPatch = Omit<Partial<Settings>, 'filters' | 'bg'> & { filters?: Partial<Filters>; bg?: Partial<Background> };
export type SettingsWrite = { margin: 'settings'; patch: SettingsPatch; replace?: boolean };

let writes: Promise<void> = Promise.resolve();
export function writeSettings({ patch, replace }: SettingsWrite): Promise<Settings> {
  const write = writes.then(async () => {
    const current = replace ? DEFAULTS : await loadSettings();
    const next = merge({ ...current, ...patch, filters: { ...current.filters, ...patch.filters }, bg: { ...current.bg, ...patch.bg } });
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
    return next;
  });
  writes = write.then(() => {}, () => {});
  return write;
}

async function submitSettings(message: SettingsWrite): Promise<Settings> {
  // All live tabs and the popup share the worker's FIFO. Storage-only callers share the local FIFO.
  if (!chrome.runtime?.sendMessage) return writeSettings(message);
  const reply = await chrome.runtime.sendMessage(message);
  if (!reply?.settings) throw new Error('设置保存失败');
  return reply.settings;
}
export function saveSettings(patch: SettingsPatch): Promise<Settings> {
  return submitSettings({ margin: 'settings', patch });
}

export function onSettingsChange(cb: (s: Settings, prev: Settings) => void): () => void {
  const listener: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area !== 'local' || !changes[SETTINGS_KEY]) return;
    cb(merge(changes[SETTINGS_KEY].newValue as Partial<Settings>), merge(changes[SETTINGS_KEY].oldValue as Partial<Settings>));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/**
 * 校验导入的设置：只取认识的字段、类型不对的丢掉，其余用默认值补齐。整体不是对象时返回 null。
 */
export function sanitizeSettings(raw: unknown): Settings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: Partial<Settings> = {};
  const pageOff = r.pageOff;
  if (Array.isArray(pageOff)) out.pageOff = REDESIGN_PAGES.filter(p => pageOff.includes(p));
  if (typeof r.privacyExternal === 'boolean') out.privacyExternal = r.privacyExternal;
  if ((UPDATE_INTERVALS as readonly number[]).includes(r.updateInterval as number)) out.updateInterval = r.updateInterval as number;
  if (typeof r.searchHistory === 'boolean') out.searchHistory = r.searchHistory;
  if (r.accent === 'classic' || r.accent === 'blue' || r.accent === 'pink' || r.accent === 'wallpaper') out.accent = r.accent;
  if (r.glass === 'soft' || r.glass === 'liquid' || r.glass === 'flat') out.glass = r.glass;
  if (isGlassPreset(r.glassPreset)) out.glassPreset = r.glassPreset;
  if (typeof r.uiEffects === 'boolean') out.uiEffects = r.uiEffects;
  if (typeof r.dynamicVideoOnly === 'boolean') out.dynamicVideoOnly = r.dynamicVideoOnly;
  if (r.favColumns === 2 || r.favColumns === 3 || r.favColumns === 4) out.favColumns = r.favColumns;
  const bool = (k: 'enabled' | 'hoverPreview' | 'watch' | 'intro' | 'footprint' | 'weather' | 'favDirect' | 'autoWeb' | 'webScroll' | 'watchHeaderHide' | 'watchHdLayout' | 'headerStatic' | 'speedKeys' | 'replyTree' | 'idDrag' | 'monoNum' | 'reduceMotion' | 'wide' | 'hideAds' | 'sponsorSkip' | 'danmakuJump' | 'danmakuAirborne' | 'msgRemind' | 'appFeed' | 'rerank' | 'headHover' | 'tabRefresh') => { if (typeof r[k] === 'boolean') out[k] = r[k] as boolean; };
  bool('sponsorSkip'); bool('danmakuJump');
  bool('danmakuAirborne');
  bool('headerStatic');
  bool('watchHdLayout');
  if (r.watchHdWidth === 360 || r.watchHdWidth === 400 || r.watchHdWidth === 440) out.watchHdWidth = r.watchHdWidth;
  if (r.watchHdTab === 'comments' || r.watchHdTab === 'recommend') out.watchHdTab = r.watchHdTab;
  bool('enabled'); bool('hoverPreview'); bool('watch'); bool('intro'); bool('footprint'); bool('weather'); bool('favDirect'); bool('autoWeb'); bool('webScroll'); bool('watchHeaderHide'); bool('speedKeys'); bool('replyTree'); bool('idDrag'); bool('monoNum');
  bool('reduceMotion'); bool('wide'); bool('hideAds'); bool('msgRemind'); bool('appFeed'); bool('rerank'); bool('headHover'); bool('tabRefresh');
  if (r.radius === 0 || r.radius === 50 || r.radius === 100 || r.radius === 150) out.radius = r.radius;
  if (r.commentSize === 14 || r.commentSize === 15 || r.commentSize === 16 || r.commentSize === 17) out.commentSize = r.commentSize;
  if (typeof r.bodyFont === 'string') out.bodyFont = cleanFont(r.bodyFont);
  if (Array.isArray(r.headHide)) out.headHide = strList(r.headHide);
  if (Array.isArray(r.headOrder)) out.headOrder = strList(r.headOrder);
  if (typeof r.headLabels === 'boolean') out.headLabels = r.headLabels;
  if (typeof r.courseEnabled === 'boolean') out.courseEnabled = r.courseEnabled;
  if (r.feedLayout === 'classic' || r.feedLayout === 'sidebar') out.feedLayout = r.feedLayout;
  if (r.dynamicSize === 14 || r.dynamicSize === 16 || r.dynamicSize === 18 || r.dynamicSize === 20) out.dynamicSize = r.dynamicSize;
  if (typeof r.feedAutoRefresh === 'boolean') out.feedAutoRefresh = r.feedAutoRefresh;
  if (typeof r.cmdK === 'boolean') out.cmdK = r.cmdK;
  if (typeof r.cdn === 'string') out.cdn = cleanHost(r.cdn);
  if (r.zoom === 100 || r.zoom === 110 || r.zoom === 120) out.zoom = r.zoom;
  if (r.titleFont === 'serif' || r.titleFont === 'sans') out.titleFont = r.titleFont;
  if (r.cols === 0 || r.cols === 4 || r.cols === 5 || r.cols === 6) out.cols = r.cols;
  out.homeDefaultTab = normalizeHomeTab(r.homeDefaultTab);
  out.classicSources = normalizeClassicSources(r.classicSources);
  out.homeGroups = normalizeHomeGroups(r.homeGroups);
  out.homeTopics = normalizeHomeTopics(r.homeTopics);
  out.homeGroupSize = normalizeHomeGroupSize(r.homeGroupSize);
  out.homeGroupUngrouped = r.homeGroupUngrouped !== false;
  out.homeFavFolders = normalizeHomeFavFolders(r.homeFavFolders);
  out.aiProvider = r.aiProvider === 'opencode-zen' ? 'opencode-zen' : 'opencode-go';
  out.aiModel = normalizeAiModel(r.aiModel);
  out.aiUseHistory = r.aiUseHistory !== false;
  out.aiUseFavorites = r.aiUseFavorites !== false;
  out.aiUseFollowing = r.aiUseFollowing !== false;
  out.aiConsent = r.aiConsent === true;
  if (r.homeWidth === 'current' || r.homeWidth === 'compact' || r.homeWidth === 'fluid') out.homeWidth = r.homeWidth;
  if (typeof r.playerCorners === 'boolean') out.playerCorners = r.playerCorners;
  if (typeof r.rtxCompat === 'boolean') out.rtxCompat = r.rtxCompat;
  if (typeof r.hdrEnhance === 'boolean') out.hdrEnhance = r.hdrEnhance;
  if (r.hdrStrength === 'soft' || r.hdrStrength === 'standard' || r.hdrStrength === 'vivid') out.hdrStrength = r.hdrStrength;
  if (typeof r.autoplayExt === 'boolean') out.autoplayExt = r.autoplayExt;
  if (typeof r.feedFollowList === 'boolean') out.feedFollowList = r.feedFollowList;
  if (typeof r.paletteSpeed === 'number') out.paletteSpeed = clampPaletteSpeed(r.paletteSpeed);
  if (r.searchStyle === 'classic' || r.searchStyle === 'new') out.searchStyle = r.searchStyle;
  out.hideHotSearch = true;
  if (typeof r.batchNav === 'boolean') out.batchNav = r.batchNav;
  if (typeof r.batchRefresh === 'boolean') out.batchRefresh = r.batchRefresh;
  if (typeof r.batchPrefetch === 'boolean') out.batchPrefetch = r.batchPrefetch;
  if (typeof r.batchAutoSize === 'boolean') out.batchAutoSize = r.batchAutoSize;
  if (typeof r.batchSize === 'number') out.batchSize = clampBatchSize(r.batchSize);
  if (Array.isArray(r.homeHide)) out.homeHide = HOME_BITS.filter((b) => (r.homeHide as unknown[]).includes(b));
  if (Array.isArray(r.homeOrder)) out.homeOrder = normalizeHomeOrder(r.homeOrder);
  if (r.theme === 'auto' || r.theme === 'light' || r.theme === 'dark') out.theme = r.theme;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 200).slice(0, 500) : undefined);
  const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined);
  const f = (r.filters && typeof r.filters === 'object' ? r.filters : {}) as Record<string, unknown>;
  out.filters = { ...DEFAULTS.filters };
  out.filters.keywords = strs(f.keywords) ?? DEFAULTS.filters.keywords;
  out.filters.ups = strs(f.ups) ?? DEFAULTS.filters.ups;
  out.filters.minViews = num(f.minViews, 1e10) ?? DEFAULTS.filters.minViews;
  out.filters.minDuration = num(f.minDuration, 86400) ?? DEFAULTS.filters.minDuration;
  const b = (r.bg && typeof r.bg === 'object' ? r.bg : {}) as Record<string, unknown>;
  const SHADERS: ShaderId[] = ['aurora', 'silk', 'mesh', 'grain', 'ice', 'veil', 'smoke', 'neuro', 'flow', 'rays', 'blend', 'flux', 'gate'];
  out.bg = {
    mode: (['random', 'fixed', 'image', 'wallpaper', 'off'] as BgMode[]).includes(b.mode as BgMode) ? (b.mode as BgMode) : DEFAULTS.bg.mode,
    shader: SHADERS.includes(b.shader as ShaderId) ? (b.shader as ShaderId) : DEFAULTS.bg.shader,
    intensity: num(b.intensity, 1) ?? DEFAULTS.bg.intensity,
    pool: Array.isArray(b.pool) ? SHADERS.filter((x) => (b.pool as unknown[]).includes(x)) : [],
    wallpaperId: typeof b.wallpaperId === 'string' ? b.wallpaperId.slice(0, 120) : '',
    blur: clampWallpaperBlur(b.blur),
    fit: isWallpaperFit(b.fit) ? b.fit : 'cover',
    rate: clampWallpaperRate(b.rate),
    rotate: isWallpaperRotate(b.rotate) ? b.rotate : 'off',
  };
  return merge(out);
}

/** 整份替换设置（导入用） */
export async function replaceSettings(next: Settings): Promise<void> {
  await submitSettings({ margin: 'settings', patch: next, replace: true });
}
