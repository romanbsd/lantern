#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
: "${DATABASE_URL:?DATABASE_URL is required to run Lantern migrations}"

cd "$repository_root"
./node_modules/.bin/tsc -p packages/db/tsconfig.json
exec node packages/db/dist/migrate-cli.js
