#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
application_root="$repository_root/apps/eve-marketing-team"
eve="$application_root/node_modules/.bin/eve"
operation=${1:-info}
role=${2:-director}

roles="director researcher growth-analyst aso-release-manager content-strategist creative-producer quality-compliance-editor lifecycle-manager"

require_role() {
  for candidate in $roles; do
    if [ "$candidate" = "$role" ]; then
      return 0
    fi
  done
  echo "unknown marketing role: $role" >&2
  exit 64
}

role_port() {
  index=0
  for candidate in $roles; do
    if [ "$candidate" = "$role" ]; then
      echo $((20200 + index))
      return 0
    fi
    index=$((index + 1))
  done
}

cd "$application_root"
case "$operation" in
  build)
    for role in $roles; do
      "$eve" info --agent "$role" --json >/dev/null
      (
        cd "$application_root/agents/$role"
        "$eve" build --skip-sandbox-prewarm
      )
    done
    exec node "$repository_root/scripts/eve-marketing-verify.mjs"
    ;;
  info)
    for role in $roles; do
      "$eve" info --agent "$role"
    done
    ;;
  verify)
    exec node "$repository_root/scripts/eve-marketing-verify.mjs"
    ;;
  start)
    require_role
    port=${LANTERN_EVE_HOST_PORT:-$(role_port)}
    exec "$eve" start --agent "$role" \
      --host "${LANTERN_EVE_HOST_BIND:-127.0.0.1}" \
      --port "$port"
    ;;
  *)
    echo "usage: $0 [build|info|verify|start] [role]" >&2
    exit 64
    ;;
esac
