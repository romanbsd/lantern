# shellcheck shell=bash

install_postgres() {
	systemctl enable --now postgresql
	local ready=0 attempt
	for attempt in $(seq 1 30); do
		if sudo -u postgres pg_isready -q; then
			ready=1
			break
		fi
		sleep 1
	done
	[[ "$ready" -eq 1 ]] || die "PostgreSQL did not become ready."
	pg_lsclusters --no-header | awk '$1=="18" && $4=="online" {found=1} END {exit !found}' ||
		die "The PostgreSQL 18 cluster is not online."
	install -d /etc/postgresql/18/main/conf.d
	printf "%s\n" "listen_addresses = 'localhost'" \
		>/etc/postgresql/18/main/conf.d/lantern.conf
	chmod 644 /etc/postgresql/18/main/conf.d/lantern.conf
	local listen
	listen="$(sudo -u postgres psql -d postgres -tA -c 'SHOW listen_addresses')"
	if [[ "$listen" != "localhost" && "$listen" != "127.0.0.1" ]]; then
		systemctl restart postgresql
	fi
	local bad
	bad="$(ss -ltn | awk '$4 ~ /:5432$/ && $4 !~ /^(127\.0\.0\.1|\[::1\]):5432$/ {print}')"
	[[ -z "$bad" ]] || die "PostgreSQL is listening outside loopback: ${bad}"
}

role_exists() {
	local name="$1"
	local found
	found="$(sudo -u postgres psql -d postgres -tA -c "SELECT 1 FROM pg_roles WHERE rolname = '${name}'")"
	[[ "$found" == "1" ]]
}

create_login_role() {
	local name="$1"
	local password="$2"
	local superuser="$3"
	if role_exists "$name"; then
		return 0
	fi
	local attribute="NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION"
	if [[ "$superuser" == "yes" ]]; then
		attribute="SUPERUSER NOCREATEDB CREATEROLE NOREPLICATION"
	fi
	LANTERN_ROLE_PASSWORD="$password" \
		sudo --preserve-env=LANTERN_ROLE_PASSWORD -u postgres \
		psql -v ON_ERROR_STOP=1 -v role_name="$name" -v role_attributes="$attribute" \
		-d postgres <<'SQL'
\getenv role_password LANTERN_ROLE_PASSWORD
SELECT format(
  'CREATE ROLE %I WITH LOGIN PASSWORD %L %s',
  :'role_name',
  :'role_password',
  :'role_attributes'
)
\gexec
SQL
}

assert_role_flags() {
	local name="$1"
	local expected="$2"
	local flags
	flags="$(sudo -u postgres psql -d postgres -tA -c "SELECT rolsuper::int || '|' || rolcreaterole::int FROM pg_roles WHERE rolname = '${name}'")"
	[[ "$flags" == "$expected" ]] ||
		die "Role ${name} has flags ${flags}; expected ${expected}. Refusing to change it."
}

ensure_database() {
	local name="$1"
	local owner="$2"
	local exists owner_now
	exists="$(sudo -u postgres psql -d postgres -tA -c "SELECT 1 FROM pg_database WHERE datname = '${name}'")"
	if [[ "$exists" != "1" ]]; then
		sudo -u postgres psql -v ON_ERROR_STOP=1 -d postgres \
			-c "CREATE DATABASE \"${name}\" OWNER \"${owner}\" TEMPLATE template1;"
	fi
	owner_now="$(sudo -u postgres psql -d postgres -tA -c "SELECT pg_catalog.pg_get_userbyid(datdba) FROM pg_database WHERE datname = '${name}'")"
	[[ "$owner_now" == "$owner" ]] || die "Database ${name} is owned by ${owner_now}."
	sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$name" -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto;'
	sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$name" -c 'CREATE EXTENSION IF NOT EXISTS vector;'
}

verify_login() {
	local database="$1"
	local user="$2"
	local password="$3"
	local pgpass
	pgpass="$(mktemp)"
	chmod 600 "$pgpass"
	printf '127.0.0.1:5432:%s:%s:%s\n' "$database" "$user" "$password" >"$pgpass"
	if ! PGPASSFILE="$pgpass" psql -h 127.0.0.1 -U "$user" -d "$database" \
		-v ON_ERROR_STOP=1 -c 'SELECT 1' >/dev/null; then
		rm -f "$pgpass"
		die "The password in deploy.env does not open ${database} as ${user}. Refusing to change it."
	fi
	rm -f "$pgpass"
}

configure_database() {
	# shellcheck disable=SC1091
	set -a
	source /etc/lantern/deploy.env
	set +a
	local migrator_password payload_password
	migrator_password="$(url_password "$DATABASE_URL")"
	payload_password="$(url_password "$PAYLOAD_DATABASE_URL")"
	[[ "$(url_user "$DATABASE_URL")" == "lantern_migrator" ]] ||
		die "DATABASE_URL must use the lantern_migrator role."
	[[ "$(url_database "$DATABASE_URL")" == "lantern" ]] ||
		die "DATABASE_URL must use the lantern database."
	[[ "$(url_user "$PAYLOAD_DATABASE_URL")" == "lantern_payload" ]] ||
		die "PAYLOAD_DATABASE_URL must use the lantern_payload role."
	[[ "$(url_database "$PAYLOAD_DATABASE_URL")" == "lantern_payload" ]] ||
		die "PAYLOAD_DATABASE_URL must use the lantern_payload database."
	[[ "$DATABASE_URL" == *"@127.0.0.1:5432/"* || "$DATABASE_URL" == *"@localhost:5432/"* ]] ||
		die "DATABASE_URL must target local PostgreSQL."
	create_login_role lantern_migrator "$migrator_password" yes
	create_login_role lantern_payload "$payload_password" no
	assert_role_flags lantern_migrator "1|1"
	assert_role_flags lantern_payload "0|0"
	local vector_ready
	vector_ready="$(sudo -u postgres psql -d postgres -tA -c "SELECT 1 FROM pg_available_extensions WHERE name = 'vector'")"
	if [[ "$vector_ready" != "1" ]]; then
		systemctl restart postgresql
		vector_ready="$(sudo -u postgres psql -d postgres -tA -c "SELECT 1 FROM pg_available_extensions WHERE name = 'vector'")"
	fi
	[[ "$vector_ready" == "1" ]] || die "The vector extension is not available to PostgreSQL."
	sudo -u postgres psql -v ON_ERROR_STOP=1 -d template1 -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto;'
	sudo -u postgres psql -v ON_ERROR_STOP=1 -d template1 -c 'CREATE EXTENSION IF NOT EXISTS vector;'
	ensure_database lantern lantern_migrator
	ensure_database lantern_payload lantern_payload
	verify_login lantern lantern_migrator "$migrator_password"
	verify_login lantern_payload lantern_payload "$payload_password"
}
