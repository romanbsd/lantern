#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
environment_file=${LANTERN_ENV_FILE:-.env}

cd "$repository_root"
if [ ! -f "$environment_file" ]; then
  echo "$environment_file does not exist; copy .env.example and configure it first." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$environment_file"
set +a

exec ./node_modules/.bin/tsx packages/agent-runtime/src/worker.ts
