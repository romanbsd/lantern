#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 3 || "$1" != "--yes" ]]; then
  echo "usage: restore.sh --yes <database-url> <dump-file>" >&2
  exit 2
fi

database_url=$2
dump_file=$3
if [[ ! -f "$dump_file" ]]; then
  echo "dump file not found: $dump_file" >&2
  exit 2
fi

pg_restore --exit-on-error --clean --if-exists --no-owner --no-acl --dbname="$database_url" "$dump_file"
