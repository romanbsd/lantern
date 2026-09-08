#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source_dir="$root_dir/vendor/mcp-factory"
tools_dir="${LANTERN_TOOLS_DIR:-$root_dir/var/tools}"

if [[ ! -f "$source_dir/google-play-mcp/Cargo.toml" ]]; then
  echo "Google Play MCP submodule is missing; run: git submodule update --init vendor/mcp-factory" >&2
  exit 1
fi

cargo build --locked --release \
  --manifest-path "$source_dir/google-play-mcp/Cargo.toml"
install -d -m 0755 "$tools_dir"
install -m 0755 "$source_dir/google-play-mcp/target/release/google-play-mcp" \
  "$tools_dir/google-play-mcp"

printf 'Installed Google Play MCP at %s\n' "$tools_dir/google-play-mcp"
