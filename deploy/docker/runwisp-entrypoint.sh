#!/usr/bin/env sh
set -eu

# Prepare Eve fleet env/secrets and start the RunWisp daemon.
# Desired service definitions come from reconcile (eve-fleet sync / server);
# this entrypoint only materializes env files and directories.

lantern_root=${LANTERN_ROOT:-/opt/lantern/current}
fleet_env=${LANTERN_EVE_FLEET_ENV_FILE:-/etc/lantern/eve-fleet.env}
secrets_dir=${LANTERN_EVE_WORKER_SECRETS_DIR:-/etc/lantern/eve-workers}
conf_d=${LANTERN_EVE_WORKERS_TOML_DIR:-/etc/runwisp/conf.d}
fleet_var=${LANTERN_EVE_FLEET_VAR_DIR:-$lantern_root/var/eve-fleet}
socket=${RUNWISP_SOCKET:-/run/lantern/runwisp.sock}
socket_dir=$(dirname "$socket")
data_dir=${RUNWISP_DATA:-/var/lib/runwisp}
workflow_root=${LANTERN_EVE_WORKFLOW_DIR:-/var/lib/lantern/eve-workflow}
roles_file=${LANTERN_EVE_ROLES_FILE:-/etc/runwisp/roles.txt}
agents_root="$lantern_root/apps/eve-marketing-team/agents"
config=${RUNWISP_CONFIG:-/etc/runwisp/runwisp.toml}
host=${RUNWISP_HOST:-127.0.0.1}
port=${RUNWISP_PORT:-9477}

mkdir -p "$secrets_dir" "$conf_d" "$fleet_var" "$socket_dir" "$data_dir" "$workflow_root"

: "${OPENAI_API_KEY:?Set OPENAI_API_KEY for Eve role secrets}"

umask 077
# EVE_DEV=1 selects Eve's loopback localDev() auth. These workers bind
# 127.0.0.1 and are not Vercel deployments, so session routes would
# otherwise require Vercel OIDC and reject the worker client with 401.
cat >"$fleet_env" <<EOF
LANTERN_ROOT=$lantern_root
LANTERN_OPENAI_MODEL=${LANTERN_OPENAI_MODEL:-gpt-6-luna}
LANTERN_OPENAI_LARGE_MODEL=${LANTERN_OPENAI_LARGE_MODEL:-gpt-6.1-sol}
LANTERN_OPENAI_MAX_OUTPUT_TOKENS=${LANTERN_OPENAI_MAX_OUTPUT_TOKENS:-4000}
LANTERN_EVE_MODEL_CONTEXT_WINDOW_TOKENS=${LANTERN_EVE_MODEL_CONTEXT_WINDOW_TOKENS:-400000}
LANTERN_EVE_MAX_INPUT_TOKENS=${LANTERN_EVE_MAX_INPUT_TOKENS:-100000}
LANTERN_EVE_SESSION_TIMEOUT_MS=${LANTERN_EVE_SESSION_TIMEOUT_MS:-900000}
LANTERN_EVE_MAX_TOKEN_COST_USD=${LANTERN_EVE_MAX_TOKEN_COST_USD:-2}
EVE_DEV=${EVE_DEV:-1}
EOF

while IFS= read -r role || [ -n "$role" ]; do
  case "$role" in
    '' | \#*) continue ;;
  esac
  mkdir -p "$workflow_root/$role" "$agents_root/$role"
  if [ ! -L "$agents_root/$role/.eve" ]; then
    rm -rf "$agents_root/$role/.eve"
    ln -s "$workflow_root/$role" "$agents_root/$role/.eve"
  fi
  printf 'OPENAI_API_KEY=%s\n' "$OPENAI_API_KEY" >"$secrets_dir/$role.env"
  if [ "$role" = "researcher" ] && [ -n "${UNIFAPI_API_KEY:-}" ]; then
    printf 'UNIFAPI_API_KEY=%s\n' "$UNIFAPI_API_KEY" >>"$secrets_dir/$role.env"
  fi
done <"$roles_file"

# Named volumes often arrive root-owned; RunWisp/Eve run as node.
if [ "$(id -u)" -eq 0 ]; then
  chown -R node:node \
      /etc/lantern \
      /etc/runwisp/conf.d \
      /var/lib/runwisp \
      "$workflow_root" \
      /run/lantern \
      "$fleet_var"
  fi

if [ ! -f "$conf_d/eve-workers.toml" ]; then
  cp /etc/runwisp/eve-workers.seed.toml "$conf_d/eve-workers.toml"
fi

if [ ! -f "$fleet_var/agent-hosts.json" ]; then
  cp /etc/runwisp/agent-hosts.seed.json "$fleet_var/agent-hosts.json"
fi

if [ "$(id -u)" -eq 0 ]; then
  chown node:node "$conf_d/eve-workers.toml" "$fleet_var/agent-hosts.json" 2>/dev/null || true
  exec setpriv --reuid=node --regid=node --init-groups \
    runwisp daemon --config "$config" --data "$data_dir" --socket "$socket" \
    --host "$host" --port "$port"
fi

exec runwisp daemon --config "$config" --data "$data_dir" --socket "$socket" \
  --host "$host" --port "$port"
