#!/bin/sh
set -eu
# Owned one-shot container only; canonical PostgreSQL and RunWisp/Eve share this host.
[ "$(id -u)" = 0 ] || { echo 'Container fixture setup requires root' >&2; exit 1; }
fixture_scenario=recovery
case "${1:-recovery}" in
  recovery) fixture_script=/workspace/scripts/eve-native-recovery-drill.mjs ;;
  # The queue drill's baseline scenario token is recovery, not queue.
  queue) fixture_script=/workspace/scripts/eve-native-queue-drill.mjs ;;
  cancellation) fixture_script=/workspace/scripts/eve-native-queue-drill.mjs; fixture_scenario=cancellation ;;
  ambiguity) fixture_script=/workspace/scripts/eve-native-queue-drill.mjs; fixture_scenario=ambiguity ;;
  deployed) fixture_script=/workspace/scripts/eve-native-queue-drill.mjs; fixture_scenario=deployed ;;
  *) echo 'usage: native recovery container [recovery|queue|cancellation|ambiguity|deployed]' >&2; exit 64 ;;
esac
pg_ctlcluster 18 main start
seed=$(runuser -u postgres -- psql -v ON_ERROR_STOP=1 -Atc "SELECT EXISTS (SELECT FROM pg_roles WHERE rolname='lantern_native') OR EXISTS (SELECT FROM pg_database WHERE datname='lantern_native_test')")
[ "$seed" = f ] || { echo 'Refusing retained native fixture seed' >&2; exit 1; }
fixture_password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
fixture_nonce=$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')
LANTERN_FIXTURE_PASSWORD="$fixture_password" runuser --preserve-environment -u postgres -- psql -v ON_ERROR_STOP=1 <<'SQL'
\getenv fixture_password LANTERN_FIXTURE_PASSWORD
CREATE ROLE lantern_native LOGIN PASSWORD :'fixture_password' NOSUPERUSER NOBYPASSRLS;
SQL
runuser -u postgres -- createdb --owner=lantern_native lantern_native_test
runuser -u postgres -- psql -v ON_ERROR_STOP=1 -d lantern_native_test -c 'CREATE EXTENSION vector'
LANTERN_NATIVE_FIXTURE_NONCE="$fixture_nonce" runuser --preserve-environment -u postgres -- psql -v ON_ERROR_STOP=1 -d lantern_native_test <<'SQL'
\getenv fixture_nonce LANTERN_NATIVE_FIXTURE_NONCE
CREATE TABLE lantern_native_fixture_guard (nonce uuid NOT NULL);
ALTER TABLE lantern_native_fixture_guard OWNER TO lantern_native;
INSERT INTO lantern_native_fixture_guard VALUES (:'fixture_nonce');
SQL
DATABASE_URL="postgres://lantern_native:$fixture_password@127.0.0.1:5432/lantern_native_test" \
LANTERN_NATIVE_FIXTURE_NONCE="$fixture_nonce" \
exec runuser --preserve-environment -u lantern -- node "$fixture_script" "$fixture_scenario"
