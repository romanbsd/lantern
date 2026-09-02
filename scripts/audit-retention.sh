#!/usr/bin/env sh
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"
retention_days=${LANTERN_AUDIT_RETENTION_DAYS:-180}

case "$retention_days" in
  *[!0-9]*|'') echo "LANTERN_AUDIT_RETENTION_DAYS must be a positive integer" >&2; exit 2 ;;
esac
if [ "$retention_days" -lt 1 ]; then
  echo "LANTERN_AUDIT_RETENTION_DAYS must be a positive integer" >&2
  exit 2
fi

exec psql "$DATABASE_URL" \
  --set=ON_ERROR_STOP=1 \
  --set=retention_days="$retention_days" \
  --command="WITH deleted AS (DELETE FROM audit_events WHERE occurred_at < clock_timestamp() - (:'retention_days' || ' days')::interval RETURNING 1) SELECT count(*) AS deleted_count FROM deleted;"
