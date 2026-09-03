#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${PAYLOAD_DATABASE_URL:?PAYLOAD_DATABASE_URL is required}"
: "${LANTERN_BACKUP_AGE_RECIPIENT:?LANTERN_BACKUP_AGE_RECIPIENT is required}"

backup_dir=${LANTERN_BACKUP_DIR:-/var/lib/lantern/backups}
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
artifact="$backup_dir/lantern-backup-$timestamp.tar.age"
checksum="$artifact.sha256"

mkdir -p "$backup_dir"
staging=$(mktemp -d "$backup_dir/.lantern-backup.XXXXXX")
cleanup() {
  rm -rf -- "$staging"
  rm -f -- "$artifact.tmp" "$checksum.tmp"
}
trap cleanup EXIT INT TERM

for command in age pg_dump pg_restore node tar; do
  command -v "$command" >/dev/null || { echo "$command is required" >&2; exit 2; }
done
sha256_file() {
  if command -v sha256sum >/dev/null; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

control_dump="$staging/lantern-control.dump"
payload_dump="$staging/lantern-payload.dump"
pg_dump --format=custom --no-owner --no-acl \
  --file="$control_dump" "$DATABASE_URL"
pg_dump --format=custom --no-owner --no-acl \
  --file="$payload_dump" "$PAYLOAD_DATABASE_URL"
pg_restore --list "$control_dump" >/dev/null
pg_restore --list "$payload_dump" >/dev/null

control_sha=$(sha256_file "$control_dump")
payload_sha=$(sha256_file "$payload_dump")
node -e '
  const [createdAt, controlSha, payloadSha] = process.argv.slice(1);
  process.stdout.write(JSON.stringify({
    formatVersion: 1,
    createdAt,
    recoveryOrder: ["lantern-control", "payload", "mnemon-rebuild"],
    databases: {
      "lantern-control": { file: "lantern-control.dump", sha256: controlSha },
      payload: { file: "lantern-payload.dump", sha256: payloadSha }
    }
  }, null, 2) + "\n");
' "$timestamp" "$control_sha" "$payload_sha" > "$staging/manifest.json"

tar -C "$staging" -cf "$staging/lantern-backup.tar" \
  manifest.json lantern-control.dump lantern-payload.dump
age --encrypt --recipient "$LANTERN_BACKUP_AGE_RECIPIENT" \
  --output "$artifact.tmp" "$staging/lantern-backup.tar"
mv "$artifact.tmp" "$artifact"
artifact_sha=$(sha256_file "$artifact")
printf '%s  %s\n' "$artifact_sha" "$(basename "$artifact")" > "$checksum.tmp"
mv "$checksum.tmp" "$checksum"

if [[ -n "${LANTERN_BACKUP_S3_URI:-}" ]]; then
  command -v aws >/dev/null || { echo "aws is required when LANTERN_BACKUP_S3_URI is set" >&2; exit 2; }
  destination=${LANTERN_BACKUP_S3_URI%/}
  aws s3 cp "$artifact" "$destination/$(basename "$artifact")"
  # The checksum is uploaded last and acts as the completed-upload marker.
  aws s3 cp "$checksum" "$destination/$(basename "$checksum")"
fi

find "$backup_dir" -type f -mtime "+${LANTERN_BACKUP_LOCAL_RETENTION_DAYS:-7}" \
  \( -name 'lantern-backup-*.tar.age' -o -name 'lantern-backup-*.tar.age.sha256' \) -delete
echo "$artifact"
