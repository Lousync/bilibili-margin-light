# MARGIN 个人 Fork 维护笔记

本仓库是 [映间 MARGIN](https://github.com/jiuyang5354/bilibili-margin) 的个人 fork，基于上游 `dev` 分支。
上游代码以 MIT 许可发布，版权归 jiuyang5354；本 fork 的修改同样遵循 MIT，分发时请保留 `LICENSE` 与署名。

## 远端与分支

| 远端 | 地址 | 用途 |
| --- | --- | --- |
| `upstream` | `git@github.com:jiuyang5354/bilibili-margin.git` | 上游正式仓库 |
| `gitee` | `https://gitee.com/jiuyang5354/bilibili-margin.git` | 上游国内镜像，拉取快 |
| `origin` | `git@github.com:Lousync/bilibili-margin-light.git` | 个人 GitHub 仓库（旧） |
| `plugin` | `git@github.com:Lousync/bilibli_light_plugin.git` | 新个人 GitHub 仓库（已推送 `main` / `custom/quiet`） |

| 分支 | 用途 |
| --- | --- |
| `main` | 上游稳定版，只读 |
| `dev` | 跟踪 `upstream/dev`，只做同步，不直接开发 |
| `custom/quiet` | 个人定制分支，当前工作分支 |

同步上游：

```bash
git fetch upstream
git switch dev
git merge --ff-only upstream/dev
git switch custom/quiet
git rebase dev          # 有冲突时解决后 git rebase --continue
git push origin custom/quiet
```

如果 GitHub 直连不稳定，可先 `git fetch gitee`，再把 `upstream/dev` 换成 `gitee/dev`。
仓库当前是完整历史（867 commits），无需 `--unshallow`。

## 构建与加载

```bash
npm ci
npm run build
```

- 构建结果在 `dist/`，在 `chrome://extensions` 开启开发者模式后“加载已解压的扩展程序”，选择 `dist/`。
- `npm run build` 会先跑 `tsc --noEmit`，并校验 `package.json`、`public/manifest.json` 与 `CHANGELOG.md` 的版本一致性。
- 改版本号时要同步四处：`package.json`、`package-lock.json`、`public/manifest.json`、`CHANGELOG.md` / `CHANGELOG.en.md`。
- `npm run test:unit`：723 个单元测试，基线全绿。
- `npm run test:smoke`：需要先 build，用 Playwright 跑浏览器冒烟。
- `npm run pack`：生成 `margin.zip`；`npm run pack:firefox` 生成 Firefox 包。

## 架构速览

- **构建**：`scripts/build.mjs` 用 Vite 打多入口。content script、background、popup、autoplay 等打成 IIFE；页面模块打到 `pages/*.js`，由 `src/content/main.ts` 按需动态 `import()`。
- **启动**：`src/content/main.ts` 是总入口，先隐藏原站、注入全局 CSS，再按 `src/content/routes.ts` 判断页面：首页走 `MarginApp`，视频页走 `WatchSkin`，空间/动态/消息等走 `takeover`。
- **UI 隔离**：首页和接管页都在 `#margin-root` 的 Shadow DOM 内渲染，样式不会污染 B 站；原生页只通过 `<html class="margin-*">` 和 `data-margin-filtered` 做全局开关。
- **设置**：`src/shared/settings.ts` 定义 `Settings`、`DEFAULTS`、`merge()`、`sanitizeSettings()`，存储 key 为 `margin:settings`，只用 `chrome.storage.local`。写入经过 background service worker 串行化，再通过 `storage.onChanged` 广播给所有页面。
- **首页推荐流**：不是读 B 站 DOM，而是扩展自己调 `/x/web-interface/wbi/index/top/feed/rcmd`，在 `src/content/api/feed.ts` 里取数，`src/content/ui/app.ts` 里渲染卡片、无限滚动和“换一批”。
- **过滤**：`src/content/filter.ts` 的 `compileFilter()` 把标题关键词、UP 名/MID、最低播放量、最短时长、广告编译成一个正则/判定函数；`filter-targets.ts` 负责把 B 站对象映射成统一目标。
- **原生页过滤**：`src/content/native-filter.ts` 用 `RULES` 选择器表 + `MutationObserver` 给原生卡片打标记，CSS 只隐藏不删节点。
- **视频页**：`src/content/pages/watch.ts` 很薄，主要逻辑在 `src/content/ui/watch.ts`；右侧相关推荐仍是 B 站原生 DOM，`watch.css` 只做排版。自动连播由 MAIN world 的 `src/content/autoplay-ext.ts` 控制。
- **广告/直播/课程卡片**：统一在 `src/content/global.css` 的 `html.margin-ads-hide` 规则里。

## 自定义入口

### 1. 首页模式（订阅优先 / 空白搜索页 / 推荐流）

1. `src/shared/settings.ts`：新增 `homeMode` 字段、默认值、`merge()` 与 `sanitizeSettings()` 白名单。
2. `src/content/ui/settings-panel.ts`：在首页分组加 `segmented` 控件，并加入 `bindings` / `sync()`。
3. `src/content/ui/app.ts`：
   - 构造时读取 `homeMode`；
   - `render()` 里根据模式决定初始 tab（`recommend` / `following`）；
   - 空白模式要跳过 grid、sentinel、`load()`；
   - `update()` 检测模式变化并切换，不需要整页刷新。
4. `src/content/api/feed.ts` / `app.ts` 的 `fetchBatch()` 已有推荐流和关注流分支，不需要新接口。

### 2. 过滤规则

- 规则类型在 `Settings.filters`（`keywords`、`ups`、`minViews`、`minDuration`）。
- 扩字段顺序：`src/shared/settings.ts` → `src/content/filter.ts` → `src/content/filter-targets.ts` → `src/content/ui/settings-panel.ts` → 单元测试。
- 想加“分区/tag 白名单”“最高时长”“已看过”等，优先给 `FilterTarget` 加字段，再在 `compileFilter()` 里判定。
- 首页是渲染前过滤（不闪）；原生页是渲染后 140ms 节流标记（可能短暂可见）。

### 3. 视频页净化

- 隐藏右侧相关推荐：在 `src/content/watch.css` 给 `.recommend-list-v1` / `.video-page-card-small` 加 `display:none`。
- 隐藏“接下来播放”：`.next-play`，位置约在 `watch.css` 的 280 行附近。
- 关闭自动连播：扩 `src/content/autoplay-ext.ts` 的 `Prefs` / `DEFAULTS` / `shouldBlock`，现有 `autoplayExt` 已能阻止“推荐连播”，但依赖官方播放器为自动切集模式。
- 播完推荐浮层：`.bpx-player-ending-wrap`，建议只加 `display:none`，不要删除节点。
- 原则：不要删/移 `#playerWrap`、`.bpx-player-container`、`video`、`#commentapp`，保留原生播放器、弹幕和评论。

### 4. 新增设置项

- 布尔开关：`Settings` + `DEFAULTS` + `merge()` + `sanitizeSettings()` + `settings-panel.ts` 的 `toggle` / `bindings` / `sync()`。
- 枚举选择：同上，把 `toggle` 换成 `segmented`。
- 设置 UI 是原生 TS + Shadow DOM，不是 React/Vue；控件在 `src/content/ui/controls.ts`。
- 新设置默认值要补 `tests/unit/settings.test.ts` 的四类断言：默认值、保存回读、非法值回落、`sanitizeSettings`。

### 5. 首页手动分组

- 设置字段：`Settings.homeGroups`（`{ id, name, mids: string[] }[]`）、`homeGroupSize`（4/6/8/12）、`homeGroupUngrouped`（未分组是否单独成区）。
- 数据层：`src/content/api/follow-groups.ts`
  - `followedUps()` 拉当前账号关注列表（最多 10 页 / 500 位，慢启动限流）。
  - `groupFeed()` 只拉分组用到的 UP 的最近 5 条投稿，按发布时间聚合；每组最多返回 `size × 3` 条。
  - 没有任何有效分组时回退成「全部关注」；未归组的 UP 可单独成「未分组」区。
  - 只读关注和空间投稿，不调用任何账号写接口；内存缓存 10 分钟，最多 120 位 UP。
- UI：
  - `src/content/ui/group-editor.ts`：设置页里的分组增删改、UP 搜索多选。
  - `src/content/ui/groups.ts`：首页「分组」tab 的多行卡片区块，支持展开/收起。
  - `src/content/ui/app.ts`：`groups` tab 的挂载、切换、刷新。
- 数据模型和聚合函数的单测在 `tests/unit/follow-groups.test.ts`。

### 6. 首页收藏夹

- 设置字段：`Settings.homeFavFolders: string[]`，保存要显示的收藏夹 id；顺序就是首页区块顺序。
- 数据层：`src/content/api/home-favorites.ts`
  - `folders()` 读取自己的收藏夹列表（最多 5 页），只读名称、封面、数量、私密标记。
  - `folderVideos()` 每个选中的收藏夹取最近 20 条普通视频；内存缓存 10 分钟。
  - `buildFavSections()` 按选择顺序生成区块，跳过已删除/无效收藏夹。
- UI：
  - `src/content/ui/fav-picker.ts`：设置页里的收藏夹勾选列表，勾选后立即保存。
  - `src/content/ui/favorites-home.ts`：首页「收藏夹」tab 的区块，支持展开/收起、空状态、partial 提示。
  - `src/content/ui/app.ts`：`fav` tab 的挂载、切换、刷新；`openFavSettings()` 定位到 `#stg-home-faves`。
- 限制：当前只展示收藏夹里的普通视频（`type=2`）；番剧、课程、音频等资源会显示“没有可展示的普通视频”，后续可扩展 PGC 卡片。
- 单测在 `tests/unit/home-favorites.test.ts`。

### 7. AI 推荐

- 设置字段：`Settings.aiProvider`（`opencode-go` / `opencode-zen`）、`aiModel`、`aiUseHistory` / `aiUseFavorites` / `aiUseFollowing`、`aiConsent`。
- API key 不在 Settings 里：后台 `src/background/ai.ts` 管理 `margin:ai-key`，只存 `chrome.storage.local`，不进入设置导出、不回显。
- 端点：OpenCode Go `https://opencode.ai/zen/go/v1`，Zen `https://opencode.ai/zen/v1`；manifest 已加 `https://opencode.ai/*` 主机权限和 CSP `connect-src`。
- OpenCode Go 要求 `x-opencode-session` 请求头；后台会生成并保存一个随机 UUID（`margin:ai-session`），测试和生成请求都会自动带上，用于路由和 prompt 缓存。
- 数据层：
  - `src/content/api/ai-context.ts` 只收集历史 / 收藏 / 关注的标题、作者、时长、来源摘要，不发送 Cookie 或账号凭证。
  - `src/shared/ai.ts` 负责提示词、候选裁剪和 JSON 结果校验，只接受候选里真实存在的 bvid。
  - `src/content/api/ai-playlists.ts` 管理本地 AI 播放列表（`margin:ai-playlists`），不写 B 站收藏夹。
- UI：
  - `src/content/ui/ai-settings.ts`：设置页 AI 分类，key 保存/清除/测试、模型和数据来源。
  - `src/content/ui/ai-home.ts`：首页 AI tab，生成推荐、保存本地播放列表、打开/重命名/删除列表。
  - `src/content/ui/app.ts`：`ai` tab 的挂载和切换。
- 隐私：默认不同意，开启 `aiConsent` 后才发送摘要；详见 `PRIVACY.md`。
- 单测在 `tests/unit/ai.test.ts` 和 `tests/unit/settings.test.ts`。

### 8. 首页主题（课程 / 系列）

- 设置字段：`Settings.homeTopics`（`{ id, name, sources: HomeTopicSource[] }[]`）。一个主题可放多个来源；来源类型为 B 站 `season` 合集、`series` 系列或 `video` 单集。`homeDefaultTab` 增加 `topics`。
- 粘贴入口支持：`space.bilibili.com/{mid}/lists/{id}?type=season|series`、旧版 `channel/collectiondetail` / `seriesdetail`、视频链接和裸 BV 号。粘贴合集内的视频时，会提示“添加整个合集”或“只加这个单集”。
- 数据层：`src/content/api/topics.ts`
  - 只读 B 站公开合集目录和视频信息；合集按分集顺序加载（最多 200 集），系列按 `asc` 排序。
  - `historyList('archive')` 读取最近观看历史，用 bvid 标记 `已看` / `看到 mm:ss`；不读取 Cookie、不写 B 站。
  - `buildTopicSections()` 纯聚合：计算每个主题的总集数、已看数、下一集和 `继续学习` 位置；优先回到看到一半的视频，其次从最近看完的下一集继续。
- UI：
  - `src/content/ui/topic-editor.ts`：设置页「首页 → 主题分组」编辑器，支持新建、重命名、排序、删除、添加/移除来源。
  - `src/content/ui/topics-home.ts`：首页「主题」tab，按主题显示来源子区块、进度角标和「开始学习 / 继续学习 / 重新学习」。
  - `src/content/ui/app.ts`：`topics` tab 的挂载、切换、刷新；`openTopicSettings()` 定位到 `#stg-home-topics`。
- 隐私：只读 B 站公开合集和本人观看历史；主题配置存在本机 `margin:settings`，不发送给任何第三方。
- 单测在 `tests/unit/topics.test.ts` 和 `tests/unit/settings.test.ts`。

## 风险与边界

- **选择器是主要维护成本**：B 站改版会先坏 `native-filter.ts` 的 `RULES`、`global.css` 的 `col_*`、原生卡片文本解析；自家 `article.card` 结构风险较低。
- **接口也可能变**：推荐流字段、WBI 签名、历史游标、动态 schema 都需要回归测试。
- **不要调用账号写接口**：例如自动“不感兴趣”、自动关注/取关。纯本地过滤，避免风控。
- **不要绕过付费/登录/地区限制**；扩展只改本地渲染。
- 每次改完至少跑 `npm run build` + `npm run test:unit`；涉及首页/视频页再跑对应 Playwright 脚本。

## GitHub 远端仓库

旧个人仓库：<https://github.com/Lousync/bilibili-margin-light>，远程名 `origin`，跟踪 `custom/quiet`。
新个人仓库：<https://github.com/Lousync/bilibli_light_plugin>，远程名 `plugin`，已推送 `main` / `custom/quiet`。

后续改完提交后：

```bash
git push origin custom/quiet
git push plugin custom/quiet:custom/quiet
git push plugin custom/quiet:main   # 需要同步默认分支时
```

`dev` / `main` 目前没有推到个人仓库；需要时再显式推送。
