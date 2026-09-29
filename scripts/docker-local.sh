#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
environment_file=${LANTERN_COMPOSE_ENV_FILE:-.env.compose}
project_name=${LANTERN_COMPOSE_PROJECT:-lantern-local}
command=${1:-up}

cd "$repository_root"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required." >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 is required." >&2
  exit 1
fi

if [ ! -f "$environment_file" ]; then
  cp .env.compose.example "$environment_file"
  echo "Created $environment_file from .env.compose.example."
  echo "The placeholder OpenAI key cannot execute model calls; replace it when needed."
fi

compose() {
  docker compose -p "$project_name" --env-file "$environment_file" "$@"
}

case "$command" in
  up)
    compose config --quiet
    compose up --build -d --wait
    http_port=${LANTERN_HTTP_PORT:-$(sed -n 's/^LANTERN_HTTP_PORT=//p' "$environment_file" | tail -n 1)}
    echo "Lantern is ready at http://localhost:${http_port:-8080}"
    ;;
  down)
    compose down
    ;;
  logs)
    if [ "$#" -ge 2 ]; then
      compose logs -f "$2"
    else
      compose logs -f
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
    echo "Usage: $0 [up|down|logs [service]|status|config]" >&2
    exit 2
    ;;
esac
