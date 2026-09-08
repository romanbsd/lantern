#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
source_dir="$repository_root/vendor/app-market-mcp"

if [ ! -f "$source_dir/package-lock.json" ]; then
  echo "app-market-mcp submodule is missing; run: git submodule update --init vendor/app-market-mcp" >&2
  exit 1
fi

if [ ! -x "$repository_root/node_modules/.bin/tsc" ]; then
  echo "Lantern dependencies are missing; run: pnpm install --frozen-lockfile" >&2
  exit 1
fi

"$repository_root/node_modules/.bin/tsc" -p "$source_dir/tsconfig.json" \
  --typeRoots "$repository_root/node_modules/@types" \
  --types node
chmod 755 "$source_dir/dist/index.js"

echo "App market MCP ready: $source_dir/dist/index.js"
echo "Set LANTERN_APP_MARKET_MCP_COMMAND=$source_dir/dist/index.js"
