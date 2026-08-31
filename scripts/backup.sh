#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${PAYLOAD_DATABASE_URL:?PAYLOAD_DATABASE_URL is required}"
: "${LANTERN_BACKUP_S3_URI:?LANTERN_BACKUP_S3_URI is required}"

backup_dir=/var/lib/lantern/backups
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
control_dump="$backup_dir/lantern-control-$timestamp.dump"
payload_dump="$backup_dir/lantern-payload-$timestamp.dump"

mkdir -p "$backup_dir"
pg_dump --format=custom --no-owner --no-acl --file="$control_dump" "$DATABASE_URL"
pg_dump --format=custom --no-owner --no-acl --file="$payload_dump" "$PAYLOAD_DATABASE_URL"
sha256sum "$control_dump" "$payload_dump" > "$backup_dir/sha256-$timestamp.txt"

aws s3 cp "$control_dump" "$LANTERN_BACKUP_S3_URI/"
aws s3 cp "$payload_dump" "$LANTERN_BACKUP_S3_URI/"
aws s3 cp "$backup_dir/sha256-$timestamp.txt" "$LANTERN_BACKUP_S3_URI/"

find "$backup_dir" -type f -mtime +7 -delete
