#!/bin/sh
set -eu
# Container-only fixture: two non-root Eve hosts and PostgreSQL on one Ubuntu host.
# No mounts, production environment files, provider keys or privileged mode needed.
[ "$(id -u)" = 0 ] || { echo "Container fixture setup requires root" >&2; exit 1; }
pg_ctlcluster 18 main start
runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c "CREATE ROLE lantern_fixture LOGIN SUPERUSER PASSWORD 'fixture-only-password'"
runuser -u postgres -- createdb --owner=lantern_fixture lantern_test
printf 'Ubuntu fixture: '
. /etc/os-release
printf '%s\n' "$PRETTY_NAME"
exec runuser -u lantern -- env \
  DATABASE_URL=postgres://lantern_fixture:fixture-only-password@127.0.0.1:5432/lantern_test \
  node /workspace/scripts/eve-role-restart-drill.mjs
