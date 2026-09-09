#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
entrypoint="$repository_root/vendor/aso-connect/mcp-server.js"

if [ ! -f "$entrypoint" ]; then
  echo "ASO Connect submodule is missing; run: git submodule update --init vendor/aso-connect" >&2
  exit 1
fi

node_command=${LANTERN_ASO_CONNECT_NODE_COMMAND:-node}
exec "$node_command" "$entrypoint"
