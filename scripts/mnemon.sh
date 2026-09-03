#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
mnemon_root="$repository_root/packages/mnemon"
command=${1:-help}

run_vitest() {
  test_path=$1
  cd "$mnemon_root"
  "$repository_root/node_modules/.bin/vitest" run "$test_path"
}

case "$command" in
  build)
    cd "$repository_root"
    ./node_modules/.bin/tsc -p packages/mnemon/tsconfig.build.json
    ;;
  typecheck)
    cd "$repository_root"
    ./node_modules/.bin/tsc --noEmit -p packages/mnemon/tsconfig.json
    ;;
  test)
    run_vitest test
    ;;
  test-unit)
    run_vitest test/unit
    ;;
  test-integration)
    if [ -z "${MNEMON_DATABASE_URL:-${DATABASE_URL:-}}" ]; then
      echo "MNEMON_DATABASE_URL or DATABASE_URL is required" >&2
      exit 2
    fi
    run_vitest test/integration
    ;;
  test-parity)
    run_vitest test/integration/parity.test.ts
    ;;
  origin-check)
    source_path=${2:-}
    expected_revision=${3:-}
    if [ -z "$source_path" ] || [ -z "$expected_revision" ]; then
      echo "usage: $0 origin-check SOURCE_PATH EXPECTED_REVISION" >&2
      exit 2
    fi
    source_root=$(git -C "$source_path" rev-parse --show-toplevel 2>/dev/null) || {
      echo "source path is not inside a Git worktree: $source_path" >&2
      exit 2
    }
    actual_revision=$(git -C "$source_root" rev-parse HEAD)
    if [ "$actual_revision" != "$expected_revision" ]; then
      echo "origin revision mismatch: expected $expected_revision, found $actual_revision" >&2
      exit 1
    fi
    if [ -n "$(git -C "$source_root" status --porcelain --untracked-files=all)" ]; then
      echo "origin worktree is dirty: $source_root" >&2
      exit 1
    fi
    if [ ! -f "$source_root/LICENSE" ]; then
      echo "origin LICENSE is missing: $source_root/LICENSE" >&2
      exit 1
    fi
    if ! cmp -s "$source_root/LICENSE" "$mnemon_root/LICENSE"; then
      echo "origin LICENSE does not match packages/mnemon/LICENSE" >&2
      exit 1
    fi
    echo "Mnemon origin verified at $actual_revision"
    ;;
  help|-h|--help)
    echo "usage: $0 {build|typecheck|test|test-unit|test-integration|test-parity|origin-check}"
    ;;
  *)
    echo "unknown Mnemon operation: $command" >&2
    exit 2
    ;;
esac
