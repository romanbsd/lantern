#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

cd "$repository_root"
./node_modules/.bin/vitest run --coverage

# Nock patches process-global HTTP state. Keep strict VCR replay in its own
# single-worker process so it cannot interfere with tests that open listeners.
./node_modules/.bin/vitest run --config vitest.vcr.config.ts

cd "$repository_root/packages/ui"
./node_modules/.bin/vitest run --coverage
