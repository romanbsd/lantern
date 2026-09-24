#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
fixture_root="$repository_root/apps/eve-host-fixture"
eve="$fixture_root/node_modules/.bin/eve"
operation=${1:-eval}

case "$operation" in
  build)
    cd "$fixture_root"
    exec "$eve" build --skip-sandbox-prewarm
    ;;
  eval)
    cd "$fixture_root"
    exec "$eve" eval --strict --skip-report
    ;;
  start)
    cd "$fixture_root"
    exec "$eve" start --host "${LANTERN_EVE_HOST_BIND:-127.0.0.1}" \
      --port "${LANTERN_EVE_HOST_PORT:-2000}"
    ;;
  *)
    echo "usage: $0 [build|eval|start]" >&2
    exit 64
    ;;
esac
