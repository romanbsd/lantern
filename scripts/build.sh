#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
runtime_only=false
case "${1:-}" in
  "") ;;
  --runtime-only) runtime_only=true ;;
  *) echo "Usage: $0 [--runtime-only]" >&2; exit 2 ;;
esac
if [ "$#" -gt 1 ]; then
  echo "Usage: $0 [--runtime-only]" >&2
  exit 2
fi
typescript_projects="
packages/company-model/tsconfig.json
packages/config/tsconfig.json
packages/contracts/tsconfig.json
packages/core/tsconfig.json
packages/observability/tsconfig.json
packages/eve-world/tsconfig.json
packages/db/tsconfig.json
packages/memory/tsconfig.json
packages/adapters/tsconfig.json
packages/models/tsconfig.json
packages/product-policies/tsconfig.json
packages/publishing/tsconfig.json
packages/agent-runtime/tsconfig.json
packages/runwisp/tsconfig.json
packages/eve-fleet/tsconfig.json
packages/server/tsconfig.json
"

if [ "$runtime_only" = false ]; then
  : "${PAYLOAD_DATABASE_URL:?PAYLOAD_DATABASE_URL is required to build the Payload app}"
  : "${LANTERN_DATABASE_URL:?LANTERN_DATABASE_URL is required to build the Payload app}"
  : "${PAYLOAD_SECRET:?PAYLOAD_SECRET is required to build the Payload app}"
  : "${LANTERN_CMS_COMMAND_SECRET:?LANTERN_CMS_COMMAND_SECRET is required to build the Payload app}"
fi

cd "$repository_root"
node packages/company-model/scripts/generate.mjs --check
for project in $typescript_projects; do
  ./node_modules/.bin/tsc -p "$project"
done

./node_modules/.bin/tsc -p vendor/app-market-mcp/tsconfig.json \
  --typeRoots ./node_modules/@types \
  --types node
chmod 755 vendor/app-market-mcp/dist/index.js

node "$repository_root/scripts/render-eve-fleet-seed.mjs" --check

# Server/worker targets need compiled packages and tool adapters, but do not
# consume the Eve host bundles or Next/Payload output.
if [ "$runtime_only" = true ]; then exit 0; fi

"$repository_root/scripts/eve-marketing-team.sh" build

cd "$repository_root/apps/cms"
# Payload's Sass loader remains more reliable under Next's stable webpack
# pipeline; Turbopack currently spawns an internal port-bound helper for it.
./node_modules/.bin/next build --webpack
"$repository_root/scripts/package-cms.sh"
