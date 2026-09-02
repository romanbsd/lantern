#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
mode=${1:-write}

cd "$repository_root"
case "$mode" in
  write) exec node packages/company-model/scripts/generate.mjs ;;
  check) exec node packages/company-model/scripts/generate.mjs --check ;;
  *)
    echo "Usage: $0 [write|check]" >&2
    exit 2
    ;;
esac
