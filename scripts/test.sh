#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

cd "$repository_root"
# HTTP route suites open ephemeral listeners. Two workers avoid intermittent
# socket hang-ups and Node 26 worker-startup stalls under the full portfolio load.
# Thread workers preserve file isolation without fork-handshake timeouts. Some
# subprocess-backed tests need more than Vitest's five-second default when V8
# coverage is collecting across the whole portfolio.
./node_modules/.bin/vitest run --coverage --pool=threads --maxWorkers=2 --testTimeout=15000

# Nock patches process-global HTTP state. Keep strict VCR replay in its own
# single-worker process so it cannot interfere with tests that open listeners.
./node_modules/.bin/vitest run --config vitest.vcr.config.ts
