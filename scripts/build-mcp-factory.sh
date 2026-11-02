#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source_dir="$root_dir/vendor/mcp-factory"
tools_dir="${LANTERN_TOOLS_DIR:-$root_dir/var/tools}"
servers="google-play-mcp google-analytics-mcp app-store-connect-mcp"
verify=false
case "${1:-}" in
  "") ;;
  --verify) verify=true ;;
  *) echo "Usage: $0 [--verify]" >&2; exit 2 ;;
esac
if [[ $# -gt 1 ]]; then echo "Usage: $0 [--verify]" >&2; exit 2; fi

for server in $servers; do
  if [[ ! -f "$source_dir/$server/Cargo.toml" ]]; then
    echo "MCP factory submodule is missing $server; run: git submodule update --init vendor/mcp-factory" >&2
    exit 1
  fi
done

# A fresh, script-owned target prevents deletion of another build's artifacts.
# All servers share dependencies in this one build; only executables survive.
build_dir="$(mktemp -d "${TMPDIR:-/tmp}/lantern-mcp-build.XXXXXXXX")"
trap 'rm -rf -- "$build_dir"' EXIT
if [[ "$verify" == true ]]; then
  cargo test --locked --release --manifest-path "$source_dir/Cargo.toml" \
    --target-dir "$build_dir" -p mcp-factory-core
fi
cargo build --locked --release --manifest-path "$source_dir/Cargo.toml" \
  --target-dir "$build_dir" \
  -p google-play-mcp -p google-analytics-mcp -p app-store-connect-mcp

install -d -m 0755 "$tools_dir"
for server in $servers; do
  # Named configs support manual use. Lantern's Analytics/Apple sessions always
  # select their own private config rather than inheriting Play's legacy default.
  install -m 0755 "$build_dir/release/$server" "$tools_dir/$server"
  install -m 0644 "$source_dir/$server/config.toml" "$tools_dir/$server.toml"
  printf 'Installed %s at %s/%s\n' "$server" "$tools_dir" "$server"
done
install -m 0644 "$source_dir/google-play-mcp/config.toml" "$tools_dir/config.toml"
