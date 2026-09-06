#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
typescript_projects="
packages/company-model/tsconfig.json
packages/config/tsconfig.json
packages/contracts/tsconfig.json
packages/core/tsconfig.json
packages/observability/tsconfig.json
packages/db/tsconfig.json
packages/mnemon/tsconfig.json
packages/memory/tsconfig.json
packages/adapters/tsconfig.json
packages/models/tsconfig.json
packages/product-policies/tsconfig.json
packages/publishing/tsconfig.json
packages/agent-runtime/tsconfig.json
packages/runwisp/tsconfig.json
packages/eve-fleet/tsconfig.json
packages/server/tsconfig.json
packages/ui/tsconfig.json
apps/cms/tsconfig.json
apps/eve-marketing-team/tsconfig.json
"

cd "$repository_root"
node packages/company-model/scripts/generate.mjs --check
for project in $typescript_projects; do
  ./node_modules/.bin/tsc --noEmit -p "$project"
done
