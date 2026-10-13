#!/bin/sh
set -eu
# Container-only fixture: two non-root Eve hosts and PostgreSQL on one Ubuntu host.
# No mounts, production environment files, provider keys or privileged mode needed.
[ "$(id -u)" = 0 ] || { echo "Container fixture setup requires root" >&2; exit 1; }
pg_ctlcluster 18 main start
existing_seed=$(runuser -u postgres -- psql -v ON_ERROR_STOP=1 -Atc "SELECT EXISTS (SELECT FROM pg_roles WHERE rolname='lantern_fixture') OR EXISTS (SELECT FROM pg_database WHERE datname='lantern_test')")
case "$existing_seed" in
  t|f) ;;
  *) echo 'Fixture seed probe failed' >&2; exit 1 ;;
esac
if [ "$existing_seed" = t ]; then
  echo 'Refusing existing fixture seed; create a fresh container' >&2
  exit 1
fi
fixture_password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
LANTERN_FIXTURE_PASSWORD="$fixture_password" runuser --preserve-environment -u postgres -- psql -v ON_ERROR_STOP=1 <<'SQL'
\getenv fixture_password LANTERN_FIXTURE_PASSWORD
CREATE ROLE lantern_fixture LOGIN CREATEDB CREATEROLE PASSWORD :'fixture_password';
SQL
runuser -u postgres -- createdb --owner=lantern_fixture lantern_test
printf 'Ubuntu fixture: '
. /etc/os-release
printf '%s\n' "$PRETTY_NAME"
DATABASE_URL="postgres://lantern_fixture:$fixture_password@127.0.0.1:5432/lantern_test" \
exec runuser --preserve-environment -u lantern -- \
  node /workspace/scripts/eve-role-restart-drill.mjs
