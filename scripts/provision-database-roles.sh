#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

if [[ ! -f packages/db/dist/provision-roles-cli.js ]]; then
  ./node_modules/.bin/tsc -p packages/config/tsconfig.json
  ./node_modules/.bin/tsc -p packages/db/tsconfig.json
fi

exec node packages/db/dist/provision-roles-cli.js
