# shellcheck shell=bash

# Keep an existing file. Service environment files hold generated secrets.
# Assignments are written directly so a rejected value stops before install.
write_env() {
	local file="$1"
	local owner="$2"
	local group="$3"
	local mode="$4"
	local tmp i
	local -a pairs
	shift 4
	[[ $(($# % 2)) -eq 0 ]] || die "Environment assignments must be key/value pairs."
	if [[ -e "$file" ]]; then
		return 0
	fi
	pairs=("$@")
	i=0
	while [[ "$i" -lt "${#pairs[@]}" ]]; do
		require_env_literal "${pairs[i]}" "${pairs[i + 1]}"
		i=$((i + 2))
	done
	tmp="$(mktemp)"
	i=0
	while [[ "$i" -lt "${#pairs[@]}" ]]; do
		put_env "${pairs[i]}" "${pairs[i + 1]}" >>"$tmp" || {
			rm -f "$tmp"
			die "Could not write ${file}."
		}
		i=$((i + 2))
	done
	install -o "$owner" -g "$group" -m "$mode" "$tmp" "$file" || {
		rm -f "$tmp"
		die "Could not install ${file}."
	}
	rm -f "$tmp"
	log "Wrote ${file}."
}

public_origin() {
	printf '%s' "${LANTERN_PUBLIC_URL:-https://${APP_HOST}}"
}

deploy_value() {
	env_get_file /etc/lantern/deploy.env "$1"
}

service_value() {
	local file="$1"
	local key="$2"
	local value
	if [[ -f "$file" ]]; then
		value="$(env_get_file "$file" "$key" || true)"
		[[ -n "$value" ]] || die "Missing ${key} in ${file}."
		printf '%s' "$value"
		return 0
	fi
	openssl rand -hex 32
}

write_generated_env() {
	local control_password payload_password api_password worker_password dashboard_password
	local payload_secret command_secret origin
	control_password="$(openssl rand -hex 32)"
	payload_password="$(openssl rand -hex 32)"
	api_password="$(openssl rand -hex 32)"
	worker_password="$(openssl rand -hex 32)"
	dashboard_password="$(openssl rand -hex 32)"
	payload_secret="$(openssl rand -hex 32)"
	command_secret="$(openssl rand -hex 32)"
	origin="$(public_origin)"
	local control_url="postgresql://lantern_migrator:${control_password}@127.0.0.1:5432/lantern"
	local payload_url="postgresql://lantern_payload:${payload_password}@127.0.0.1:5432/lantern_payload"
	write_env /etc/lantern/deploy.env root lantern 640 \
		DATABASE_URL "$control_url" \
		PAYLOAD_DATABASE_URL "$payload_url" \
		LANTERN_DATABASE_URL "postgresql://lantern_dashboard:${dashboard_password}@127.0.0.1:5432/lantern" \
		PAYLOAD_SECRET "$payload_secret" \
		LANTERN_CMS_COMMAND_SECRET "$command_secret" \
		LANTERN_API_DB_PASSWORD "$api_password" \
		LANTERN_WORKER_DB_PASSWORD "$worker_password" \
		LANTERN_DASHBOARD_DB_PASSWORD "$dashboard_password" \
		LANTERN_BACKUP_AGE_RECIPIENT "$LANTERN_BACKUP_AGE_RECIPIENT" \
		LANTERN_BACKUP_S3_URI "${LANTERN_BACKUP_S3_URI:-}"
}

write_service_files() {
	local origin control_url payload_url api_password worker_password dashboard_password
	local payload_secret command_secret auth_secret opensoul_secret
	origin="$(public_origin)"
	control_url="$(deploy_value DATABASE_URL)"
	payload_url="$(deploy_value PAYLOAD_DATABASE_URL)"
	api_password="$(deploy_value LANTERN_API_DB_PASSWORD)"
	worker_password="$(deploy_value LANTERN_WORKER_DB_PASSWORD)"
	dashboard_password="$(deploy_value LANTERN_DASHBOARD_DB_PASSWORD)"
	payload_secret="$(deploy_value PAYLOAD_SECRET)"
	command_secret="$(deploy_value LANTERN_CMS_COMMAND_SECRET)"
	auth_secret="$(service_value /etc/lantern/server.env BETTER_AUTH_SECRET)"
	opensoul_secret="$(service_value /etc/lantern/server.env LANTERN_OPENSOUL_SIGNING_SECRET)"
	local api_url="postgresql://lantern_api:${api_password}@127.0.0.1:5432/lantern"
	local worker_url="postgresql://lantern_worker:${worker_password}@127.0.0.1:5432/lantern"
	local dashboard_url="postgresql://lantern_dashboard:${dashboard_password}@127.0.0.1:5432/lantern"
	local input_price="${LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS:-1000000}"
	local output_price="${LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS:-2000000}"
	local large_input_price="${LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS:-3000000}"
	local large_output_price="${LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS:-4000000}"

	write_env /etc/lantern/server.env root lantern 640 \
		NODE_ENV production \
		DATABASE_URL "$api_url" \
		LANTERN_HOST 127.0.0.1 \
		LANTERN_PUBLIC_URL "$origin" \
		LANTERN_LOG_LEVEL info \
		LANTERN_RUNWISP_SOCKET /run/lantern/runwisp.sock \
		LANTERN_CMS_COMMAND_SECRET "$command_secret" \
		LANTERN_CMS_SERVICE_ID payload-cms \
		BETTER_AUTH_SECRET "$auth_secret" \
		LANTERN_OPENSOUL_SIGNING_SECRET "$opensoul_secret" \
		LANTERN_OPENSOUL_SERVICE_ID opensoul \
		PAYLOAD_PUBLIC_URL "$origin"
	write_env /etc/lantern/worker.env root lantern 640 \
		NODE_ENV production \
		DATABASE_URL "$worker_url" \
		LANTERN_LOG_LEVEL info \
		OPENAI_LOG warn \
		LANTERN_WORKER_HEALTH_HOST 127.0.0.1 \
		LANTERN_EVE_AGENT_HOSTS_JSON_FILE /opt/lantern/current/var/eve-fleet/agent-hosts.json \
		LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS "$input_price" \
		LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS "$output_price" \
		LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS "$large_input_price" \
		LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS "$large_output_price" \
		PAYLOAD_SERVER_URL http://127.0.0.1:3211 \
		PAYLOAD_PUBLIC_URL "$origin"
	write_env /etc/lantern/cms.env root lantern 640 \
		NODE_ENV production \
		PAYLOAD_DB_PUSH false \
		PAYLOAD_DATABASE_URL "$payload_url" \
		LANTERN_DATABASE_URL "$dashboard_url" \
		PAYLOAD_SECRET "$payload_secret" \
		LANTERN_CMS_COMMAND_SECRET "$command_secret" \
		LANTERN_CMS_SERVICE_ID payload-cms \
		LANTERN_COMMAND_URL http://127.0.0.1:3210 \
		PAYLOAD_SERVER_URL http://127.0.0.1:3211 \
		PAYLOAD_PUBLIC_URL "$origin"
	write_env /etc/lantern/eve-fleet.env root lantern 640 \
		LANTERN_ROOT /opt/lantern/current \
		LANTERN_OPENAI_MODEL gpt-6-luna \
		LANTERN_OPENAI_LARGE_MODEL gpt-6.1-sol \
		LANTERN_OPENAI_MAX_OUTPUT_TOKENS 4000 \
		LANTERN_EVE_MODEL_CONTEXT_WINDOW_TOKENS 400000 \
		LANTERN_EVE_MAX_INPUT_TOKENS 100000 \
		LANTERN_EVE_SESSION_TIMEOUT_MS 900000 \
		LANTERN_EVE_MAX_TOKEN_COST_USD 2 \
		EVE_DEV 1
	write_env /etc/lantern/backup.env root lantern 640 \
		DATABASE_URL "$control_url" \
		PAYLOAD_DATABASE_URL "$payload_url" \
		LANTERN_BACKUP_AGE_RECIPIENT "$LANTERN_BACKUP_AGE_RECIPIENT" \
		LANTERN_BACKUP_S3_URI "${LANTERN_BACKUP_S3_URI:-}"
}

harden_deploy_env() {
	local file="/etc/lantern/deploy.env"
	[[ -f "$file" && ! -L "$file" ]] || die "deploy.env must be a regular file."
	chown root:lantern "$file"
	chmod 640 "$file"
	[[ "$(stat -c '%U:%G %a' "$file")" == "root:lantern 640" ]] ||
		die "deploy.env must be root:lantern 0640."
	local key value
	for key in DATABASE_URL PAYLOAD_DATABASE_URL LANTERN_DATABASE_URL PAYLOAD_SECRET \
		LANTERN_CMS_COMMAND_SECRET LANTERN_API_DB_PASSWORD LANTERN_WORKER_DB_PASSWORD \
		LANTERN_DASHBOARD_DB_PASSWORD LANTERN_BACKUP_AGE_RECIPIENT; do
		value="$(env_get_file "$file" "$key" || true)"
		[[ -n "$value" && "$value" != *CHANGE_ME* ]] || die "deploy.env is missing ${key}."
	done
}

ensure_runtime_env() {
	install -d -o root -g lantern -m 0750 /etc/lantern /etc/lantern/eve-workers
	if [[ ! -f /etc/lantern/deploy.env ]]; then
		local existing
		for existing in server.env worker.env cms.env eve-fleet.env backup.env; do
			[[ ! -e "/etc/lantern/$existing" ]] ||
				die "/etc/lantern/${existing} exists without deploy.env. Refusing to generate a second secret set."
		done
		write_generated_env
	else
		log "Keeping the existing deploy.env."
	fi
	harden_deploy_env
	write_service_files
	ensure_eve_secrets
	ensure_runwisp_config
}

ensure_eve_secrets() {
	local role
	[[ -f "${SOURCE_ROOT}/deploy/runwisp/roles.txt" ]] || die "Missing Eve role list."
	while IFS= read -r role || [[ -n "$role" ]]; do
		case "$role" in
			'' | \#*) continue ;;
		esac
		[[ "$role" =~ ^[a-z0-9-]+$ ]] || die "Unexpected Eve role name."
		write_env "/etc/lantern/eve-workers/${role}.env" root lantern 640 \
			OPENAI_API_KEY "$OPENAI_API_KEY"
	done <"${SOURCE_ROOT}/deploy/runwisp/roles.txt"
}

ensure_runwisp_config() {
	# These files contain no secrets. Refresh them from the checkout on every run.
	install -o root -g root -m 644 \
		"${SOURCE_ROOT}/deploy/runwisp/runwisp.toml" /etc/runwisp/runwisp.toml
	install -o root -g root -m 644 \
		"${SOURCE_ROOT}/deploy/runwisp/roles.txt" /etc/runwisp/roles.txt
	install -d -o lantern -g lantern -m 0750 /etc/runwisp/conf.d /var/lib/runwisp
}
