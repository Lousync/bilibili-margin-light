import { build } from 'vite';
import { wgslVitePlugin } from '@vgpu/wgsl/loader-vite';
import { cp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import { transformRadii } from './radius.mjs';
import { validateRelease } from './release-check.mjs';

// 圆角强度（v0.50，设置 → 布局与细节 → 圆角）：把 CSS 里所有 px / em 圆角改成乘 --margin-rk（html 上设置，默认 1）。
// 普通圆角使用浏览器原生 squircle；圆形和胶囊保留 round。不支持新属性的浏览器沿用 border-radius。
const radiusPlugin = {
  name: 'margin-radius',
  enforce: 'post',
  transform(code, id) {
    if (!/\.(css|ts)(\?|$)/.test(id) || !code.includes('radius')) return null;
    const out = transformRadii(code);
    return out === code ? null : { code: out, map: null };
  },
};

// webwallgl@3.1.1 在扩展场景沙箱中需要以下兼容处理。
// 1. resolveMountConfig 白名单漏透传 bake: o.bake（types.d.ts 已声明且 mountScene 已消费）；
// 2. defaultBakeCache 里 `typeof caches` 在不透明源直接抛 SecurityError，需用 try/catch 探测。
const webwallglSandboxPlugin = {
  name: 'margin-webwallgl-sandbox',
  transform(code, id) {
    if (!id.replace(/\\/g, '/').includes('/node_modules/webwallgl/')) return null;
    let out = code;
    out = out.replace(
      'localAssets: o.localAssets',
      'localAssets: o.localAssets, bake: o.bake',
    );
    out = out.replace(
      'const hasCacheApi = typeof caches !== "undefined";',
      'const hasCacheApi = (() => { try { return typeof caches !== "undefined"; } catch { return false; } })();',
    );
    // Wallpaper Engine broadcasts a number returned by Scale.update() to x/y/z.
    // Match the per-frame update site; animation events also have a similar Vec3 conversion.
    out = out.replace(
      'const ret = run.sandbox.callUpdate(v);\n              const o = ret &&',
      'const ret = run.sandbox.callUpdate(v);\n              const o = run.field === "scale" && Number.isFinite(ret) ? { x: ret, y: ret, z: ret } : ret &&',
    );
    return out === code ? null : { code: out, map: null };
  },
};

const manifest = JSON.parse(await readFile('public/manifest.json', 'utf8'));
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const changelog = await readFile('CHANGELOG.md', 'utf8');
const changelogEn = await readFile('CHANGELOG.en.md', 'utf8');
const { zhGroups } = validateRelease({ manifest, pkg, changelogZh: changelog, changelogEn });
const define = { __MARGIN_RELEASE_NOTES__: JSON.stringify(zhGroups) };

// 经典脚本（IIFE）：内容脚本入口、弹窗、后台 service worker、动态壁纸页
const entries = [
  { name: 'content', entry: 'src/content/main.ts' },
  { name: 'courses', entry: 'src/content/courses.ts' },
  { name: 'modalFrame', entry: 'src/content/modal-frame.ts' },
  { name: 'popup', entry: 'src/popup/popup.ts' },
  { name: 'background', entry: 'src/background/sw.ts' },
  { name: 'autoplayExt', entry: 'src/content/autoplay-ext.ts' },
  { name: 'danmakuDefault', entry: 'src/content/danmaku-default.ts' },
  { name: 'wallpaperStage', entry: 'src/wallpaper/stage.ts' },
  { name: 'wallpaperAudio', entry: 'src/wallpaper/audio-owner.ts' },
  { name: 'wallpaperManager', entry: 'src/wallpaper/manager.ts' },
  { name: 'wallpaperSandbox', entry: 'src/wallpaper/scene-sandbox.ts' },
  { name: 'wallpaperVisualizer', entry: 'src/wallpaper/visualizer-sandbox.ts' },
];
// 按路由动态 import 的页面模块（ES，共享代码自动拆成 pages/chunk-*.js）
const PAGES = ['home', 'watch', 'space', 'message', 'history', 'feed', 'detail', 'space-hooks', 'danmaku-jump', 'danmaku-airborne', 'channel-carousel', 'search-exact'];

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });

for (const { name, entry } of entries) {
  await build({
    configFile: false, define,
    publicDir: false,
    logLevel: 'warn',
    plugins: [wgslVitePlugin({ minify: { whitespace: true } }), radiusPlugin, webwallglSandboxPlugin],
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      target: 'chrome110',
      minify: !process.env.NOMIN,
      lib: { entry, name: `margin_${name}`, formats: ['iife'], fileName: () => `${name}.js` },
    },
  });
}

await build({
  configFile: false, define,
  publicDir: false,
  logLevel: 'warn',
  plugins: [wgslVitePlugin({ minify: { whitespace: true } }), radiusPlugin],
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome110',
    minify: !process.env.NOMIN,
    lib: {
      entry: Object.fromEntries(PAGES.map((p) => [p, `src/content/pages/${p}.ts`])),
      formats: ['es'],
      fileName: (_f, name) => `pages/${name}.js`,
    },
    rolldownOptions: { output: { minify: !process.env.NOMIN, chunkFileNames: 'pages/chunk-[hash].js' } },
  },
});

// 流光（WebGPU / vgpu，约 200KB）单独打包，只有用户选到这款背景时才由内容脚本动态 import
await build({
  configFile: false, define,
  publicDir: false,
  logLevel: 'warn',
  plugins: [wgslVitePlugin({ minify: { whitespace: true } }), radiusPlugin],
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome113',
    minify: !process.env.NOMIN,
    lib: { entry: 'src/content/bg/flux/index.ts', formats: ['es'], fileName: () => 'flux.js' },
    rolldownOptions: { output: { minify: !process.env.NOMIN } },
  },
});

// Keep the archive outside startup bundles. pages/* is already accessible to the content UI.
const history = [];
for (const section of changelog.split(/^## /m).slice(1)) {
  const legacy = !/^\[?v\d/.test(section);
  const entries = legacy ? section.split(/^### /m).slice(1) : [section];
  for (const entry of entries) {
    const [heading, ...lines] = entry.split(/\r?\n/);
    const match = /^\[?(v\d+(?:\.\d+)+)(?:\]\([^)]+\))?(?:\s+·\s+(.*))?$/.exec(heading.trim());
    if (!match) continue;
    const [, version, subtitle = ''] = match;
    history.push({ version, subtitle, legacy, body: lines.join('\n').trim() });
  }
}
if (history[0]?.version !== 'v' + manifest.version_name) throw new Error('Release archive must start with the current version');
await writeFile('dist/pages/release-history.json', JSON.stringify(history));
await cp('public', 'dist', { recursive: true });
const popup = await readFile('dist/popup.html', 'utf8');
await writeFile('dist/popup.html', popup.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
  (_match, open, css, close) => open + transformRadii(css) + close));
console.log('built → dist/');
