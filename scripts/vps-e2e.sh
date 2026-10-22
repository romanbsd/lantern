#!/usr/bin/env bash
set -euo pipefail

# Disposable native-systemd rehearsal, not proof of a real VPS or live providers.
cd "$(dirname "$0")/.."
compose_file=deploy/docker/compose.vps-e2e.yml
project="lantern-vps-e2e-$(date +%s)-$$"
keep=0
build=1
for arg in "$@"; do
  case "$arg" in
    --keep) keep=1 ;;
    --skip-build) build=0 ;;
    *) echo "Usage: $0 [--keep] [--skip-build]" >&2; exit 2 ;;
  esac
done

if docker ps --format '{{.Names}}' | grep -q '^lantern-vps-e2e-'; then
  echo "A disposable VPS rehearsal is already running. Stop it before starting another full Eve fleet." >&2
  exit 1
fi

random_secret() { openssl rand -hex 24; }
export LANTERN_E2E_CONTROL_PASSWORD="$(random_secret)"
export LANTERN_E2E_PAYLOAD_PASSWORD="$(random_secret)"
export LANTERN_E2E_API_PASSWORD="$(random_secret)"
export LANTERN_E2E_WORKER_PASSWORD="$(random_secret)"
export LANTERN_E2E_DASHBOARD_PASSWORD="$(random_secret)"
export LANTERN_E2E_PAYLOAD_SECRET="$(random_secret)"
export LANTERN_E2E_COMMAND_SECRET="$(random_secret)"
export LANTERN_E2E_AUTH_SECRET="$(random_secret)"
export LANTERN_E2E_OPENSOUL_SECRET="$(random_secret)"
export LANTERN_E2E_OPERATOR_PASSWORD="$(random_secret)"

compose() { docker compose -f "$compose_file" -p "$project" "$@"; }
wait_systemd() {
  for attempt in {1..30}; do
    if compose exec -T vps systemctl list-units --no-pager --no-legend >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "Ubuntu systemd bus did not become ready within 30 seconds." >&2
  return 1
}
preflight() {
  for attempt in {1..15}; do
    if compose exec -T vps sh -c 'cd /opt/lantern/current && node scripts/g2-vps-preflight.mjs' >/dev/null; then
      echo "Native preflight passed (attempt $attempt)."
      return 0
    fi
    sleep 2
  done
  compose exec -T vps sh -c 'cd /opt/lantern/current && node scripts/g2-vps-preflight.mjs'
}
cleanup() {
  result=$?
  if (( result != 0 )); then
    echo "VPS rehearsal failed. Recent service logs:" >&2
    compose logs --tail=60 vps >&2 || true
  fi
  if (( keep == 0 )); then
    compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  else
    echo "Kept disposable Compose project: $project" >&2
  fi
}
trap cleanup EXIT

if (( build == 1 )); then
  docker pull ubuntu:latest
  docker build --progress=quiet --target build -t lantern-vps-e2e-release:local .
  docker build --progress=quiet -f deploy/docker/Dockerfile.vps-e2e -t lantern-vps-e2e-host:local .
fi
compose up -d --wait
wait_systemd
fixture_port=$(compose port vps 443 | sed 's/.*://')
fixture_url="https://lantern-e2e.localhost:$fixture_port"
compose exec -T -e "LANTERN_E2E_PUBLIC_URL=$fixture_url" vps /usr/local/bin/lantern-vps-e2e-setup
compose exec -T vps systemctl is-active --quiet postgresql@18-main.service
compose exec -T vps sh -c 'test "$(runuser -u postgres -- psql -d lantern -Atqc "SELECT to_regclass('\''public.applications'\'') IS NOT NULL")" = t'
compose exec -T vps sh -c 'test "$(runuser -u postgres -- psql -d lantern_payload -Atqc "SELECT to_regclass('\''public.users'\'') IS NOT NULL")" = t'
preflight
compose exec -T vps sh -c 'curl --fail --location --silent --show-error --max-time 20 http://127.0.0.1:3211/admin | grep -qi "<html"'
compose exec -T vps node /usr/local/bin/lantern-vps-e2e-operator
compose exec -T -e "LANTERN_E2E_PUBLIC_URL=$fixture_url" vps node /opt/lantern/current/scripts/vps-e2e-saas.mjs
echo "Disposable customer portal: $fixture_url/account"
compose exec -T vps sh -c 'test "$(runuser -u postgres -- psql -d lantern_payload -Atqc "SELECT count(*) FROM users")" = 1'
compose exec -T vps systemctl restart postgresql@18-main.service
compose exec -T vps systemctl restart lantern-runwisp.service
preflight
restarts_before=$(compose exec -T vps systemctl show lantern-runwisp.service -p NRestarts --value | tr -d '\r')
sleep 30
preflight
restarts_after=$(compose exec -T vps systemctl show lantern-runwisp.service -p NRestarts --value | tr -d '\r')
if [[ "$restarts_after" != "$restarts_before" ]]; then
  echo "RunWisp restarted unexpectedly during sustained readiness." >&2
  exit 1
fi
echo "Ubuntu native-systemd rehearsal passed (project $project)."
