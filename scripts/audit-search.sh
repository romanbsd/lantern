#!/usr/bin/env sh
set -eu

: "${DATABASE_URL:?DATABASE_URL is required}"
query=${1:-}
limit=${2:-50}

case "$limit" in
  *[!0-9]*|'') echo "limit must be a positive integer" >&2; exit 2 ;;
esac
if [ "$limit" -lt 1 ] || [ "$limit" -gt 200 ]; then
  echo "limit must be between 1 and 200" >&2
  exit 2
fi

exec psql "$DATABASE_URL" \
  --set=ON_ERROR_STOP=1 \
  --set=query="$query" \
  --set=limit="$limit" \
  --command="SELECT occurred_at, level, event_type, service, message, application_id, run_id, actor_kind, actor_id, request_id FROM audit_events WHERE (NULLIF(:'query', '') IS NULL OR search_document @@ websearch_to_tsquery('simple', :'query')) ORDER BY occurred_at DESC, id DESC LIMIT :limit;"
