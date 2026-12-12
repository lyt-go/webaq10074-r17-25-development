#!/usr/bin/env bash
# 端到端复跑入口：构建正式发布包 → 启动公开目录静态服务（北门资源延迟 2.2s）→ Playwright 验证。
set -euo pipefail
cd "$(dirname "$0")/../frontend"
npm run build >/tmp/meeting-switch-build.log 2>&1
PORT=4181
DELAY_RULES="/shuttle-guides/north-plaza.json=2200" \
  node ../e2e/release-server.mjs ./dist "$PORT" >/tmp/meeting-switch-server.log 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 50); do
  curl -sf "http://127.0.0.1:$PORT/site-shuttle-display.html" >/dev/null && break
  sleep 0.1
done
cd ../e2e
NODE_PATH=/usr/local/lib/node_modules PLAYWRIGHT_BROWSERS_PATH=/opt/s11-playwright-browsers \
  BASE_URL="http://127.0.0.1:$PORT" node meeting-switch.spec.mjs
