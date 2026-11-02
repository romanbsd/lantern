#!/usr/bin/env bash
set -euo pipefail

# Compatibility entry point; one build now supplies every supported provider.
exec "$(dirname "${BASH_SOURCE[0]}")/build-mcp-factory.sh" "$@"
