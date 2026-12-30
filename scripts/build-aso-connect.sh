#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
source_dir="$repository_root/vendor/aso-connect"

if [ ! -f "$source_dir/package-lock.json" ]; then
  echo "ASO Connect submodule is missing; run: git submodule update --init vendor/aso-connect" >&2
  exit 1
fi

node_command=${LANTERN_ASO_CONNECT_NODE_COMMAND:-node}
npm_command=${LANTERN_ASO_CONNECT_NPM_COMMAND:-npm}
node_major=$($node_command -p 'process.versions.node.split(".")[0]')
if [ "$node_major" -lt 22 ]; then
  echo "ASO Connect requires Node 22 or newer after Lantern's better-sqlite3 compatibility override" >&2
  exit 1
fi

policy_file=$(mktemp)
trap 'rm -f "$policy_file"' EXIT HUP INT TERM
printf '%s\n' 'allow-scripts=better-sqlite3' 'strict-allow-scripts=true' >"$policy_file"
NPM_CONFIG_USERCONFIG="$policy_file" $npm_command ci --omit=dev --ignore-scripts --prefix "$source_dir"
NPM_CONFIG_USERCONFIG="$policy_file" $npm_command install \
  --no-save \
  --package-lock=false \
  --omit=dev \
  --prefix "$source_dir" \
  better-sqlite3@13.2.0
echo "ASO Connect ready at pinned revision: $source_dir/mcp-server.js"
echo "Set LANTERN_ASO_CONNECT_COMMAND=$repository_root/scripts/run-aso-connect-mcp.sh"
