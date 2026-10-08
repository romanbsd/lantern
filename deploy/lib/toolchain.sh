# shellcheck shell=bash

. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/node-version.sh"

install_os_packages() {
	export DEBIAN_FRONTEND=noninteractive
	retry apt-get update
	apt-cache show postgresql-18 >/dev/null 2>&1 ||
		die "PostgreSQL 18 is not in this Ubuntu archive."
	apt-cache show postgresql-18-pgvector >/dev/null 2>&1 ||
		die "postgresql-18-pgvector is not in this Ubuntu archive."
	retry apt-get install -y \
		-o Dpkg::Options::=--force-confdef \
		-o Dpkg::Options::=--force-confold \
		ca-certificates curl git unzip openssl iproute2 sudo \
		build-essential python3 python3-venv libatomic1 xz-utils age \
		logrotate nginx certbot python3-certbot-nginx ufw \
		postgresql-18 postgresql-18-pgvector postgresql-client-18
	if [[ -n "${LANTERN_BACKUP_S3_URI:-}" ]]; then
		retry apt-get install -y \
			-o Dpkg::Options::=--force-confdef \
			-o Dpkg::Options::=--force-confold \
			awscli
	fi
}

ensure_user() {
	if ! id lantern >/dev/null 2>&1; then
		if [[ -d /var/lib/lantern ]]; then
			useradd --system --home-dir /var/lib/lantern --shell /bin/bash --user-group lantern
		else
			useradd --system --create-home --home-dir /var/lib/lantern --shell /bin/bash --user-group lantern
		fi
	fi
	[[ "$(getent passwd lantern | cut -d: -f6)" == "/var/lib/lantern" ]] ||
		die "The lantern user must have home /var/lib/lantern."
	local lantern_shell
	lantern_shell="$(getent passwd lantern | cut -d: -f7)"
	case "$lantern_shell" in
		*/nologin | */false)
			usermod --shell /bin/bash lantern
			;;
	esac
	passwd -l lantern >/dev/null
	install -d -o lantern -g lantern -m 0750 \
		/var/lib/lantern /var/lib/lantern/backups /var/lib/lantern/eve-workflow \
		/opt/lantern /opt/lantern/releases /var/lib/runwisp /etc/runwisp/conf.d
	install -d -o root -g lantern -m 0750 /etc/lantern /etc/lantern/eve-workers
	install -d -o root -g root -m 0755 /var/lib/lantern-git /usr/local/lib/lantern-deploy
	install -d -o root -g root -m 0750 /var/log/lantern
}

node_tarball_spec() {
	case "$(uname -m)" in
		x86_64)
			NODE_ARCH=linux-x64
			NODE_SHA256="$NODE_SHA256_LINUX_X64"
			;;
		aarch64 | arm64)
			NODE_ARCH=linux-arm64
			NODE_SHA256="$NODE_SHA256_LINUX_ARM64"
			;;
		*)
			die "Unsupported architecture $(uname -m)."
			;;
	esac
}

install_node() {
	node_tarball_spec
	if [[ "$(/usr/bin/node --version 2>/dev/null || true)" == "v${NODE_VERSION}" ]]; then
		log "Node.js ${NODE_VERSION} is already installed."
		return 0
	fi
	local tmp archive prefix
	tmp="$(mktemp -d)"
	archive="$tmp/node.tar.xz"
	prefix="/usr/local/lib/nodejs"
	retry curl -fsSL --max-time 180 \
		-o "$archive" \
		"https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-${NODE_ARCH}.tar.xz"
	printf '%s  %s\n' "$NODE_SHA256" "$archive" | sha256sum -c -
	tar -xJf "$archive" -C "$tmp"
	rm -rf -- "$prefix"
	mv "$tmp/node-v${NODE_VERSION}-${NODE_ARCH}" "$prefix"
	rm -rf -- "$tmp"
	ln -sfn "$prefix/bin/node" /usr/bin/node
	ln -sfn "$prefix/bin/npm" /usr/bin/npm
	ln -sfn "$prefix/bin/npx" /usr/bin/npx
	ln -sfn "$prefix/bin/corepack" /usr/bin/corepack
	[[ "$(/usr/bin/node --version)" == "v${NODE_VERSION}" ]] ||
		die "Node.js ${NODE_VERSION} is not active at /usr/bin/node."
}

install_pnpm() {
	export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
	corepack enable
	corepack prepare "pnpm@${PNPM_VERSION}" --activate
	ln -sfn /usr/local/lib/nodejs/bin/pnpm /usr/bin/pnpm
	[[ "$(pnpm --version)" == "$PNPM_VERSION" ]] ||
		die "pnpm ${PNPM_VERSION} is not active."
}

install_journal_limits() {
	local file="/etc/systemd/journald.conf.d/lantern.conf"
	[[ -f "$file" ]] && return 0
	install -d /etc/systemd/journald.conf.d
	cat >"$file" <<'EOF'
[Journal]
SystemMaxUse=1G
SystemKeepFree=2G
MaxRetentionSec=14day
Compress=yes
EOF
	systemctl restart systemd-journald
}
