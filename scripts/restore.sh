#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# -ne 5 || "$1" != "--yes" || "$2" != "--isolated" ]]; then
  echo "usage: restore.sh --yes --isolated <control-database-url> <payload-database-url> <backup.tar.age>" >&2
  exit 2
fi

: "${LANTERN_BACKUP_AGE_IDENTITY:?LANTERN_BACKUP_AGE_IDENTITY is required}"
control_url=$3
payload_url=$4
artifact=$5
checksum="$artifact.sha256"

for file in "$artifact" "$checksum" "$LANTERN_BACKUP_AGE_IDENTITY"; do
  [[ -f "$file" ]] || { echo "required file not found: $file" >&2; exit 2; }
done
for required_command in age pg_restore node tar; do
  command -v "$required_command" >/dev/null || { echo "$required_command is required" >&2; exit 2; }
done
sha256_file() {
  if command -v sha256sum >/dev/null; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

control_name=$(node -e 'const u=new URL(process.argv[1]); process.stdout.write(decodeURIComponent(u.pathname.slice(1)))' "$control_url")
payload_name=$(node -e 'const u=new URL(process.argv[1]); process.stdout.write(decodeURIComponent(u.pathname.slice(1)))' "$payload_url")
for name in "$control_name" "$payload_name"; do
  case "-$name-" in
    *-restore-*|*-restore_*|*_restore-*|*_restore_*|*-drill-*|*-drill_*|*_drill-*|*_drill_*) ;;
    *)
      echo "refusing non-isolated target database: $name (name must contain restore or drill as a segment)" >&2
      exit 2
      ;;
  esac
done
[[ "$control_url" != "$payload_url" ]] || { echo "control and Payload targets must differ" >&2; exit 2; }

expected_artifact_sha=$(awk 'NR == 1 {print $1}' "$checksum")
[[ "$(sha256_file "$artifact")" == "$expected_artifact_sha" ]] || { echo "encrypted artifact checksum mismatch" >&2; exit 1; }

staging=$(mktemp -d "${TMPDIR:-/tmp}/lantern-restore.XXXXXX")
cleanup() { rm -rf -- "$staging"; }
trap cleanup EXIT INT TERM
age --decrypt --identity "$LANTERN_BACKUP_AGE_IDENTITY" \
  --output "$staging/backup.tar" "$artifact"

tar -tf "$staging/backup.tar" > "$staging/members.txt"
while IFS= read -r member; do
  [[ "$member" != /* && "$member" != *".."* ]] || {
    echo "unsafe backup member: $member" >&2
    exit 2
  }
done < "$staging/members.txt"
tar -C "$staging" -xf "$staging/backup.tar"

node -e '
  const fs = require("node:fs");
  const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (manifest.formatVersion !== 1) throw new Error("unsupported backup format");
  const expected = ["lantern-control", "payload", "mnemon-rebuild"];
  if (JSON.stringify(manifest.recoveryOrder) !== JSON.stringify(expected)) throw new Error("invalid recovery order");
  for (const name of ["lantern-control", "payload"]) {
    if (!/^[a-f0-9]{64}$/.test(manifest.databases?.[name]?.sha256 ?? "")) throw new Error(`invalid ${name} digest`);
  }
' "$staging/manifest.json"

control_sha=$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).databases["lantern-control"].sha256)' "$staging/manifest.json")
payload_sha=$(node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).databases.payload.sha256)' "$staging/manifest.json")
[[ "$(sha256_file "$staging/lantern-control.dump")" == "$control_sha" ]] || { echo "control dump checksum mismatch" >&2; exit 1; }
[[ "$(sha256_file "$staging/lantern-payload.dump")" == "$payload_sha" ]] || { echo "Payload dump checksum mismatch" >&2; exit 1; }
pg_restore --list "$staging/lantern-control.dump" >/dev/null
pg_restore --list "$staging/lantern-payload.dump" >/dev/null

echo "Restoring Lantern control state into isolated database $control_name"
pg_restore --exit-on-error --clean --if-exists --no-owner --no-acl \
  --dbname="$control_url" "$staging/lantern-control.dump"
echo "Restoring Payload state into isolated database $payload_name"
pg_restore --exit-on-error --clean --if-exists --no-owner --no-acl \
  --dbname="$payload_url" "$staging/lantern-payload.dump"

DATABASE_URL="$control_url" node "$(dirname -- "$0")/reconcile-recovery.mjs"
DATABASE_URL="$control_url" node "$(dirname -- "$0")/rebuild-memory.mjs"

echo "Restore drill completed: Lantern (including Mnemon) and Payload restored; Mnemon projection reconciled"
