#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
project=${LANTERN_COMPOSE_PROJECT:-lantern-local}
env_file=${LANTERN_COMPOSE_ENV_FILE:-.env.compose}
[[ "$env_file" = /* ]] || env_file="$root/$env_file"
backup_dir=${LANTERN_COMPOSE_BACKUP_DIR:-$root/.lantern-dev/pilot-backups}
identity_file=${LANTERN_COMPOSE_BACKUP_IDENTITY_FILE:-$root/.lantern-dev/pilot-secrets/backup-age-identity.txt}
[[ "$backup_dir" = /* ]] || backup_dir="$root/$backup_dir"
[[ "$identity_file" = /* ]] || identity_file="$root/$identity_file"

fail() { printf '%s\n' "$1" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "$1 is required"; }
compose() { docker compose -p "$project" --env-file "$env_file" -f "$root/docker-compose.yml" "$@"; }
hash_file() { shasum -a 256 "$1" | awk '{print $1}'; }
mode_of() {
  node -e 'process.stdout.write((require("node:fs").statSync(process.argv[1]).mode & 0o777).toString(8))' "$1"
}

[[ $# -ge 1 ]] || fail "usage: compose-backup.sh backup | rehearse <archive>"
action=$1
[[ -f "$env_file" && ! -L "$env_file" ]] || fail "compose environment file is missing or unsafe"
need docker; need age; need age-keygen; need tar; need node; need shasum
docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is required"
prepare_paths() {
  if [[ "$action" == backup ]]; then
    [[ ! -L "$backup_dir" ]] || fail "backup directory is unsafe"
    mkdir -m 700 -p "$backup_dir"
  fi
  [[ -d "$backup_dir" && ! -L "$backup_dir" ]] || fail "backup directory is missing or unsafe"
  backup_dir=$(cd -- "$backup_dir" && pwd -P)
  [[ $(mode_of "$backup_dir") == 700 ]] || fail "backup directory must have mode 0700"
  identity_parent=$(dirname -- "$identity_file")
  [[ ! -L "$identity_parent" ]] || fail "identity directory must not be a symlink"
  if [[ "$action" == backup ]]; then mkdir -m 700 -p "$identity_parent"; fi
  [[ -d "$identity_parent" && ! -L "$identity_parent" ]] || fail "identity directory is missing or unsafe"
  identity_parent=$(cd -- "$identity_parent" && pwd -P)
  [[ $(mode_of "$identity_parent") == 700 ]] || fail "identity directory must have mode 0700"
  identity="$identity_parent/$(basename -- "$identity_file")"
  case "$identity" in "$backup_dir"/*) fail "backup identity must be outside the archive directory";; esac
}

case "$action" in
backup)
  [[ $# == 1 ]] || fail "usage: compose-backup.sh backup"
  prepare_paths
  [[ ! -L "$identity" ]] || fail "backup identity path is unsafe"
  if [[ -e "$identity" || -L "$identity" ]]; then
    [[ -f "$identity" && ! -L "$identity" ]] || fail "backup identity path is unsafe"
    [[ $(mode_of "$identity") == 600 ]] || fail "backup identity must have mode 0600"
  else
    key_tmp=$(mktemp "$identity_parent/.identity.XXXXXX")
    age-keygen >"$key_tmp" 2>/dev/null || { rm -f -- "$key_tmp"; fail "could not create backup identity"; }
    chmod 600 "$key_tmp"
    if ! ln "$key_tmp" "$identity" 2>/dev/null; then rm -f -- "$key_tmp"; fail "backup identity already exists"; fi
    rm -f -- "$key_tmp"
  fi
  recipient=$(age-keygen -y "$identity" 2>/dev/null) || fail "backup identity is invalid"
  staging=$(mktemp -d "$backup_dir/.compose-backup.XXXXXX")
  cleanup() { [[ -n ${staging:-} && -d "$staging" ]] && rm -rf -- "$staging"; }
  trap cleanup EXIT
  for service in lantern-db payload-db; do
    case "$service" in lantern-db) user=lantern_migrator; db=lantern;; payload-db) user=lantern_payload; db=lantern_payload;; esac
    dump="$staging/$service.dump"
    compose exec -T "$service" pg_dump --format=custom --no-owner --no-acl -U "$user" -d "$db" >"$dump" || fail "database dump failed for $service"
    compose exec -T "$service" pg_restore --list <"$dump" >/dev/null || fail "database dump validation failed for $service"
  done
  applications_count=$(compose exec -T lantern-db psql -At -U lantern_migrator -d lantern -c 'SELECT count(*) FROM applications') || fail "could not count applications"
  payload_users_count=$(compose exec -T payload-db psql -At -U lantern_payload -d lantern_payload -c 'SELECT count(*) FROM public.users') || fail "could not count Payload users"
  [[ "$applications_count" =~ ^[0-9]+$ && "$payload_users_count" =~ ^[0-9]+$ ]] || fail "database count query returned invalid data"
  node - "$staging" "$project" "$applications_count" "$payload_users_count" <<'NODE'
const fs=require('node:fs'), crypto=require('node:crypto'), path=require('node:path');
const dir=process.argv[2], project=process.argv[3], applications=Number(process.argv[4]), payloadUsers=Number(process.argv[5]);
const databases={};
for (const name of ['lantern-db','payload-db']) { const file=`${name}.dump`; databases[name]={file,sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,file))).digest('hex')}; }
fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({formatVersion:1,createdAt:new Date().toISOString(),sourceProject:project,counts:{applications,payloadUsers},databases},null,2)+'\n',{mode:0o600});
NODE
  tar_file="$staging/backup.tar"
  tar -C "$staging" -cf "$tar_file" manifest.json lantern-db.dump payload-db.dump
  timestamp=$(date -u +%Y%m%dT%H%M%SZ)
  archive="$backup_dir/lantern-compose-$timestamp-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n').tar.age"
  age -r "$recipient" -o "$staging/encrypted.age" "$tar_file" >/dev/null 2>&1 || fail "backup encryption failed"
  ln "$staging/encrypted.age" "$archive" 2>/dev/null || fail "backup archive name collision"
  printf 'Backup succeeded: %s (2 databases)\n' "$archive"
  ;;
rehearse)
  [[ $# == 2 && -f "$2" && ! -L "$2" ]] || fail "usage: compose-backup.sh rehearse <archive>"
  archive=$(cd -- "$(dirname -- "$2")" && pwd -P)/$(basename -- "$2")
  prepare_paths
  [[ -f "$identity" && ! -L "$identity" && $(mode_of "$identity") == 600 ]] || fail "backup identity is missing or unsafe"
  staging=$(mktemp -d "${TMPDIR:-/tmp}/lantern-compose-rehearse.XXXXXX")
  project="lantern-restore-test-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
  started=0
safe_resources() {
  local ids labels
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project") || return 1
  for id in $ids; do labels=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$id") || return 1; [[ "$labels" == "$project" ]] || return 1; done
  ids=$(docker volume ls -q --filter "label=com.docker.compose.project=$project") || return 1
  for id in $ids; do labels=$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$id") || return 1; [[ "$labels" == "$project" ]] || return 1; done
}
cleanup() {
  if [[ ${started:-0} == 1 ]]; then
    if safe_resources; then compose down --volumes --remove-orphans >/dev/null 2>&1 || printf 'Rehearsal cleanup failed; inspect project %s\n' "$project" >&2
    else printf 'Rehearsal resource ownership is uncertain; project retained: %s\n' "$project" >&2; fi
  fi
  [[ -n ${staging:-} && -d "$staging" ]] && rm -rf -- "$staging"
}
trap cleanup EXIT
  age -d -i "$identity" -o "$staging/backup.tar" "$archive" >/dev/null 2>&1 || fail "backup decryption failed"
  tar -tf "$staging/backup.tar" >"$staging/members"
  tar -tvf "$staging/backup.tar" >"$staging/types"
  awk 'substr($0,1,1)!="-" {exit 1}' "$staging/types" || fail "archive contains a non-regular member"
  node - "$staging/backup.tar" "$staging" <<'NODE'
const fs=require('node:fs'),cp=require('node:child_process');
const expected=['manifest.json','lantern-db.dump','payload-db.dump'];
const members=fs.readFileSync(process.argv[3]+'/members','utf8').trim().split('\n');
if (members.length!==3 || members.some((m,i)=>m!==expected[i])) throw Error('archive contains unexpected members');
cp.execFileSync('tar',['-xf',process.argv[2],'-C',process.argv[3]]);
const m=JSON.parse(fs.readFileSync(process.argv[3]+'/manifest.json','utf8'));
  if (m.formatVersion!==1 || typeof m.createdAt!=='string' || typeof m.sourceProject!=='string' || !Number.isSafeInteger(m.counts?.applications) || m.counts.applications<0 || !Number.isSafeInteger(m.counts?.payloadUsers) || m.counts.payloadUsers<0 || Object.keys(m.databases||{}).sort().join(',')!=='lantern-db,payload-db') throw Error('invalid backup manifest');
const crypto=require('node:crypto');
for (const [name,file] of [['lantern-db','lantern-db.dump'],['payload-db','payload-db.dump']]) {
 const d=m.databases[name]; if (d.file!==file || !/^[a-f0-9]{64}$/.test(d.sha256) || crypto.createHash('sha256').update(fs.readFileSync(process.argv[3]+'/'+file)).digest('hex')!==d.sha256) throw Error('backup digest mismatch');
}
NODE
  # Refuse reuse and verify every discovered resource belongs to this generated project.
  containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
  volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
  [[ -z "$containers" && -z "$volumes" ]] || fail "generated rehearsal project unexpectedly has resources"
  started=1
  compose up -d --wait --wait-timeout 180 lantern-db payload-db
  for service in lantern-db payload-db; do compose exec -T "$service" pg_restore --list <"$staging/$service.dump" >/dev/null || fail "dump validation failed for $service"; done
  for service in lantern-db payload-db; do
    case "$service" in lantern-db) user=lantern_migrator; db=lantern;; payload-db) user=lantern_payload; db=lantern_payload;; esac
    compose exec -T "$service" pg_restore --exit-on-error --no-owner --no-acl -U "$user" -d "$db" <"$staging/$service.dump" || fail "restore failed for $service"
  done
  applications_count=$(compose exec -T lantern-db psql -At -U lantern_migrator -d lantern -c 'SELECT count(*) FROM applications') || fail "could not read back applications"
  payload_users_count=$(compose exec -T payload-db psql -At -U lantern_payload -d lantern_payload -c 'SELECT count(*) FROM public.users') || fail "could not read back Payload users"
  expected_counts=$(node -e 'const m=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(`${m.counts.applications} ${m.counts.payloadUsers}`)' "$staging/manifest.json")
  [[ "$applications_count $payload_users_count" == "$expected_counts" ]] || fail "restored application or Payload user counts differ from backup manifest"
  safe_resources || fail "rehearsal resources ownership is uncertain; project retained: $project"
  compose down --volumes --remove-orphans
  started=0
  printf 'Rehearsal succeeded: restored 2 databases and removed isolated project %s\n' "$project"
  ;;
*) fail "usage: compose-backup.sh backup | rehearse <archive>" ;;
esac
