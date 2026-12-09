#!/usr/bin/env bash
# 带本地 MARGIN 构建启动 Chromium。
# 用法：./scripts/launch-margin.sh
# 可用 CHROMIUM_BIN 指定浏览器路径，默认使用 snap 版 Chromium。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST="$ROOT/dist"
BIN="${CHROMIUM_BIN:-/snap/bin/chromium}"

if [ ! -f "$DIST/manifest.json" ]; then
  echo "找不到 $DIST/manifest.json，请先运行 npm run build" >&2
  exit 1
fi

if pgrep -f "$BIN" >/dev/null 2>&1; then
  echo "Chromium 已在运行：命令行 --load-extension 不会注入已存在的实例。" >&2
  echo "请先关闭 Chromium，或在 chrome://extensions 手动加载：$DIST" >&2
  exit 1
fi

exec "$BIN" \
  --load-extension="$DIST" \
  --no-first-run \
  --no-default-browser-check \
  --new-window "https://www.bilibili.com/"
