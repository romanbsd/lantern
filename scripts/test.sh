#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

cd "$repository_root"
./node_modules/.bin/vitest run --coverage

cd "$repository_root/packages/ui"
./node_modules/.bin/vitest run --coverage
