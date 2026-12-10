#!/bin/sh
# Local dev: Functions host on :7071, SWA emulator (sign-in + routing) on :4280 in front of it.
# Open http://localhost:4280
set -eu
cd "$(dirname "$0")/.."

[ -f api/local.settings.json ] || {
  echo "api/local.settings.json missing. Run: npm run settings" >&2
  exit 1
}

(cd api && ../node_modules/.bin/func start --port 7071) &
FUNC_PID=$!
trap 'kill $FUNC_PID 2>/dev/null' EXIT INT TERM

npx swa start web --api-devserver-url http://localhost:7071 --port 4280
