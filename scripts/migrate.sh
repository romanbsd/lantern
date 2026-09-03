#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repository_root"
./node_modules/.bin/tsc -p packages/config/tsconfig.json
./node_modules/.bin/tsc -p packages/db/tsconfig.json
exec node packages/db/dist/migrate-cli.js
