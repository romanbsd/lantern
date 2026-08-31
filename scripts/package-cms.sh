#!/usr/bin/env sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cms_root="$repository_root/apps/cms"
standalone_app="$cms_root/.next/standalone/apps/cms"

test -f "$standalone_app/server.js"
mkdir -p "$standalone_app/.next"
cp -R "$cms_root/.next/static" "$standalone_app/.next/static"
if test -d "$cms_root/public"; then
  cp -R "$cms_root/public" "$standalone_app/public"
fi
