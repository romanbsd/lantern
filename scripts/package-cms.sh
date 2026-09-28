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

# Native and Docker releases run scripts/migrate-payload.sh from the
# repository root or /opt/lantern/cms-src, where the Payload CLI and CMS
# source are installed. The standalone server tree only receives the reviewed
# migration files so the packaged artifact contains the same schema.
mkdir -p "$standalone_app/src/migrations"
cp -R "$cms_root/src/migrations/." "$standalone_app/src/migrations/"
