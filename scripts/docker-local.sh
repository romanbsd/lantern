#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
environment_file=${LANTERN_COMPOSE_ENV_FILE:-.env.compose}
project_name=${LANTERN_COMPOSE_PROJECT:-lantern-local}
command=${1:-up}

cd "$repository_root"

case "$command" in
  init|doctor)
    shift
    exec node scripts/pilot-local.mjs "$command" --config "$environment_file" "$@"
    ;;
esac

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required." >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 is required." >&2
  exit 1
fi

compose() {
  docker compose -p "$project_name" --env-file "$environment_file" "$@"
}
check_health() {
  compose exec -T server node -e 'fetch("http://127.0.0.1:3210/healthz", {signal: AbortSignal.timeout(5000)}).then(async r => {if (!r.ok || (await r.json()).status !== "ok") process.exit(1)}).catch(() => process.exit(1))'
  compose exec -T worker node -e 'fetch("http://127.0.0.1:3212/healthz", {signal: AbortSignal.timeout(5000)}).then(async r => {if (!r.ok || (await r.json()).status !== "ok") process.exit(1)}).catch(() => process.exit(1))'
  compose exec -T cms node -e 'fetch("http://127.0.0.1:3211/internal/readyz", {signal: AbortSignal.timeout(5000)}).then(async r => {if (!r.ok || (await r.json()).status !== "ready") process.exit(1)}).catch(() => process.exit(1))'
  compose exec -T runwisp node -e 'Promise.all(Array.from({length:8}, (_,i) => fetch(`http://127.0.0.1:${20200+i}/eve/v1/health`, {signal: AbortSignal.timeout(5000)}).then(r => {if (!r.ok) throw new Error("unavailable")}))).catch(() => process.exit(1))'
  echo "API, worker/queue, CMS schema and eight Eve HTTP health checks passed (no provider calls)."
}

case "$command" in
  up)
    if [ ! -f "$environment_file" ]; then
      node scripts/pilot-local.mjs init --config "$environment_file"
    fi
    compose config --quiet
    compose up --build -d --wait --wait-timeout 300
    http_port=${LANTERN_HTTP_PORT:-$(sed -n 's/^LANTERN_HTTP_PORT=//p' "$environment_file" | tail -n 1)}
    echo "Lantern is ready at http://localhost:${http_port:-8080}"
    echo "Service health is not live-provider readiness. Open /operations after operator sign-in."
    ;;
  rebuild-cms)
    # Code-only, database-compatible CMS patches. Build before touching the live
    # container; --no-deps deliberately skips migrations, provisioning and Eve.
    compose config --quiet
    compose build cms
    compose up --no-deps -d --wait --wait-timeout 300 cms
    # nginx resolves its static upstream on startup, so refresh it after CMS.
    compose restart gateway
    compose up --no-deps -d --wait --wait-timeout 60 gateway
    echo "CMS/gateway refreshed. Verify signed-in navigation; provider controls were not changed."
    ;;
  rebuild-code)
    shift
    if [ "$#" -eq 0 ]; then
      echo "Specify one or more of: server worker cms." >&2
      exit 2
    fi
    refresh_gateway=false
    for service do
      case "$service" in
        server|cms) refresh_gateway=true ;;
        worker) ;;
        *) echo "Unsupported code-only service: $service" >&2; exit 2 ;;
      esac
    done
    # Only for database-compatible code changes. Build all selected images
    # before recreating anything; no dependency, migration or fleet startup.
    compose config --quiet
    compose build "$@"
    compose up --no-deps -d --wait --wait-timeout 300 "$@"
    if [ "$refresh_gateway" = true ]; then
      compose restart gateway
      compose up --no-deps -d --wait --wait-timeout 60 gateway
    fi
    check_health
    ;;
  restart)
    compose config --quiet
    # Server and worker share RunWisp's network namespace. Stop dependents
    # first so they join the new namespace only after its owner is ready.
    compose stop gateway server worker cms
    compose restart runwisp
    compose up -d --wait --wait-timeout 300
    ;;
  check)
    compose config --quiet
    check_health
    ;;
  down)
    compose down
    ;;
  logs)
    if [ "$#" -ge 2 ]; then
      compose logs --tail 100 -f "$2"
    else
      compose logs --tail 100 -f
    fi
    ;;
  status)
    compose ps
    ;;
  config)
    compose config --quiet
    echo "Compose configuration is valid."
    ;;
  *)
    echo "Usage: $0 [init [--source-env path]|doctor|up|rebuild-cms|rebuild-code <server|worker|cms>...|restart|down|check|logs [service]|status|config]" >&2
    exit 2
    ;;
esac
