#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

cd "$repository_root"
./node_modules/.bin/prettier --check .
node scripts/render-eve-fleet-seed.mjs --check
./node_modules/.bin/eslint .
./scripts/typecheck.sh
./node_modules/.bin/knip

./scripts/test.sh
node --test skills/sol-luna-workflow/tests/*.test.mjs

for script in scripts/*.sh; do
  sh -n "$script"
done
for script in deploy/lib/*.sh; do
  bash -n "$script"
done
for script in deploy/install.sh deploy/git-push/*; do
  case "$(head -n 1 "$script")" in
    '#!/usr/bin/env bash') bash -n "$script" ;;
    '#!/bin/sh') sh -n "$script" ;;
  esac
done

if git rev-parse --verify HEAD >/dev/null 2>&1; then
  git diff HEAD --check
else
  git diff --check
fi
