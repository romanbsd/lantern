#!/usr/bin/env bash
set -euo pipefail

: "${LANTERN_RESTORE_CONTROL_DATABASE_URL:?LANTERN_RESTORE_CONTROL_DATABASE_URL is required}"
: "${LANTERN_RESTORE_PAYLOAD_DATABASE_URL:?LANTERN_RESTORE_PAYLOAD_DATABASE_URL is required}"
: "${LANTERN_RESTORE_ARTIFACT:?LANTERN_RESTORE_ARTIFACT is required}"

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec "$repository_root/scripts/restore.sh" --yes --isolated \
  "$LANTERN_RESTORE_CONTROL_DATABASE_URL" \
  "$LANTERN_RESTORE_PAYLOAD_DATABASE_URL" \
  "$LANTERN_RESTORE_ARTIFACT"
