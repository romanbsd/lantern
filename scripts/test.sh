#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

cd "$repository_root"
# HTTP route suites open ephemeral listeners. Limiting concurrent files avoids
# intermittent socket hang-ups under the full portfolio load.
./node_modules/.bin/vitest run --coverage --maxWorkers=4

# Nock patches process-global HTTP state. Keep strict VCR replay in its own
# single-worker process so it cannot interfere with tests that open listeners.
./node_modules/.bin/vitest run --config vitest.vcr.config.ts

cd "$repository_root/packages/ui"
./node_modules/.bin/vitest run --coverage
