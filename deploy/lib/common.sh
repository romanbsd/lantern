# shellcheck shell=bash

# shellcheck source=env-file.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/env-file.sh"

log() {
	printf '==> %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
	trap - ERR
	printf 'error: %s\n' "$*" >&2
	exit 1
}

retry() {
	local attempt=1
	until "$@"; do
		[[ "$attempt" -ge 5 ]] && return 1
		sleep $((attempt * 2))
		attempt=$((attempt + 1))
	done
}

require_root() {
	[[ "$(id -u)" -eq 0 ]] || die "Run this script as root."
}

require_single_line() {
	local name="$1"
	local value="$2"
	[[ "$value" != *$'\n'* && "$value" != *$'\r'* ]] || die "${name} must be one line."
}

require_env_literal() {
	local name="$1"
	local value="$2"
	require_single_line "$name" "$value"
	# systemd EnvironmentFile treats \" and \ as syntax inside double quotes.
	# Dollar and backtick stay literal because these files are never sourced.
	[[ "$value" != *'"'* && "$value" != *'\\'* ]] ||
		die "${name} contains a quote or backslash."
}

put_env() {
	local key="$1"
	local value="$2"
	require_env_literal "$key" "$value"
	printf '%s="%s"\n' "$key" "$value"
}

env_get_file() {
	local file="$1"
	local key="$2"
	local line
	line="$(grep -E "^${key}=" "$file" | head -n 1 || true)"
	[[ -n "$line" ]] || return 1
	printf '%s' "$(strip_env_quotes "${line#*=}")"
}

load_operator_env() {
	local file="/etc/lantern/install.env"
	local line key value
	[[ -f "$file" ]] || return 0
	[[ ! -L "$file" ]] || die "install.env must not be a symlink."
	while IFS= read -r line || [[ -n "$line" ]]; do
		[[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
		key="${line%%=*}"
		[[ -n "${!key:-}" ]] && continue
		value="$(strip_env_quotes "${line#*=}")"
		printf -v "$key" '%s' "$value"
		export "$key"
	done <"$file"
}

usage() {
	cat <<'EOF'
Set these variables, then run deploy/install.sh as root from a git checkout
cloned outside /opt/lantern (for example /var/lib/lantern/src).

The public host is lantern.example.com. Set APP_HOST only to use another name.
CERTBOT_EMAIL receives certificate notices.
LANTERN_BACKUP_AGE_RECIPIENT is the age public recipient. Keep the private
identity off this host.
OPENAI_API_KEY is written into the Eve role secret files.
Optional: LANTERN_BACKUP_S3_URI, LANTERN_PUBLIC_URL, DEPLOY_PUBLIC_KEY.

The script saves those values in /etc/lantern/install.env. A later run reads
that file for any value you do not export. A second run keeps the database,
the generated secrets, and an existing Nginx site.
Commit the checkout first. The deploy builds that commit, in a staging
directory, and switches /opt/lantern/current only after the build finishes.
EOF
}

require_host() {
	local name="$1"
	local value="${!name}"
	[[ "$value" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]] ||
		die "${name} is not a hostname."
}

require_install_inputs() {
	APP_HOST="${APP_HOST:-lantern.example.com}"
	local missing=0
	local name
	for name in CERTBOT_EMAIL LANTERN_BACKUP_AGE_RECIPIENT OPENAI_API_KEY; do
		if [[ -z "${!name:-}" ]]; then
			printf 'Missing %s.\n' "$name" >&2
			missing=1
		fi
	done
	[[ "$missing" -eq 0 ]] || {
		usage
		die "Required install values are missing."
	}
	require_host APP_HOST
	require_env_literal APP_HOST "$APP_HOST"
	require_env_literal CERTBOT_EMAIL "$CERTBOT_EMAIL"
	require_env_literal LANTERN_BACKUP_AGE_RECIPIENT "$LANTERN_BACKUP_AGE_RECIPIENT"
	require_env_literal OPENAI_API_KEY "$OPENAI_API_KEY"
	[[ "$CERTBOT_EMAIL" == *@* ]] || die "CERTBOT_EMAIL needs an @ sign."
	[[ "$LANTERN_BACKUP_AGE_RECIPIENT" =~ ^age1[0-9a-z]+$ ]] ||
		die "LANTERN_BACKUP_AGE_RECIPIENT must be an age1 recipient."
	if [[ -n "${LANTERN_BACKUP_S3_URI:-}" ]]; then
		require_env_literal LANTERN_BACKUP_S3_URI "$LANTERN_BACKUP_S3_URI"
		[[ "$LANTERN_BACKUP_S3_URI" == s3://* ]] || die "LANTERN_BACKUP_S3_URI must start with s3://."
	fi
	if [[ -n "${DEPLOY_PUBLIC_KEY:-}" ]]; then
		require_env_literal DEPLOY_PUBLIC_KEY "$DEPLOY_PUBLIC_KEY"
	fi
	if [[ -n "${LANTERN_PUBLIC_URL:-}" ]]; then
		require_env_literal LANTERN_PUBLIC_URL "$LANTERN_PUBLIC_URL"
		[[ "$LANTERN_PUBLIC_URL" == "https://${APP_HOST}" ]] ||
			die "LANTERN_PUBLIC_URL must be https://${APP_HOST}."
	fi
	[[ -f /etc/os-release ]] || die "This host has no /etc/os-release."
	# shellcheck disable=SC1091
	. /etc/os-release
	[[ "${ID:-}" == "ubuntu" || "${ID:-}" == "debian" ]] ||
		die "This installer supports Ubuntu and Debian."
}

assert_checkout() {
	[[ -n "${SOURCE_ROOT:-}" ]] || die "SOURCE_ROOT is not set."
	case "$SOURCE_ROOT" in
		/opt/lantern | /opt/lantern/*)
			die "Clone the repository outside /opt/lantern. That tree is reserved for releases."
			;;
	esac
	git -C "$SOURCE_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
		die "Run the installer from a git checkout."
	[[ -f "${SOURCE_ROOT}/package.json" && -f "${SOURCE_ROOT}/pnpm-lock.yaml" ]] ||
		die "The checkout has no package.json or pnpm-lock.yaml."
	[[ -f "${SOURCE_ROOT}/deploy/git-push/publish" ]] ||
		die "The checkout has no deploy receiver."
	[[ -f "${SOURCE_ROOT}/deploy/nginx/lantern.conf" ]] ||
		die "The checkout has no nginx config."
	if [[ -n "$(git -C "$SOURCE_ROOT" status --porcelain)" ]]; then
		log "Worktree has uncommitted changes. The deploy builds committed HEAD only."
	fi
}

save_operator_env() {
	local file="/etc/lantern/install.env"
	[[ -e "$file" ]] && return 0
	install -d -o root -g lantern -m 0750 /etc/lantern
	(
		umask 077
		{
			put_env APP_HOST "$APP_HOST"
			put_env CERTBOT_EMAIL "$CERTBOT_EMAIL"
			put_env LANTERN_BACKUP_AGE_RECIPIENT "$LANTERN_BACKUP_AGE_RECIPIENT"
			put_env OPENAI_API_KEY "$OPENAI_API_KEY"
			put_env LANTERN_BACKUP_S3_URI "${LANTERN_BACKUP_S3_URI:-}"
			put_env LANTERN_PUBLIC_URL "${LANTERN_PUBLIC_URL:-https://${APP_HOST}}"
			put_env DEPLOY_PUBLIC_KEY "${DEPLOY_PUBLIC_KEY:-}"
		} >"$file"
	)
	chown root:root "$file"
	chmod 600 "$file"
	log "Wrote ${file}."
}

url_user() {
	local rest="${1#*://}"
	printf '%s' "${rest%%:*}"
}

url_password() {
	local rest="${1#*://}"
	rest="${rest#*:}"
	printf '%s' "${rest%%@*}"
}

url_database() {
	local rest="${1#*://}"
	rest="${rest#*@}"
	rest="${rest#*/}"
	printf '%s' "${rest%%\?*}"
}
