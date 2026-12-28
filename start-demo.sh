#!/usr/bin/env sh
cd "$(dirname "$0")" || exit 1
if [ ! -d "node_modules/ws" ]; then
  npm install --no-audit --no-fund
fi
exec node server/index.mjs
