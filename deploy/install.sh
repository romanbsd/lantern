#!/usr/bin/env bash
set -euo pipefail
umask 022

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
SOURCE_ROOT="$(cd "${HERE}/.." && pwd -P)"

# shellcheck source=lib/common.sh
. "${HERE}/lib/common.sh"
# shellcheck source=lib/toolchain.sh
. "${HERE}/lib/toolchain.sh"
# shellcheck source=lib/postgres.sh
. "${HERE}/lib/postgres.sh"
# shellcheck source=lib/secrets.sh
. "${HERE}/lib/secrets.sh"
# shellcheck source=lib/edge.sh
. "${HERE}/lib/edge.sh"
# shellcheck source=lib/receive.sh
. "${HERE}/lib/receive.sh"

main() {
	require_root
	exec 9>/var/lock/lantern-install.lock
	flock -n 9 || die "Another install is running."
	install -d -m 0750 /var/log/lantern
	exec > >(tee -a /var/log/lantern/install.log) 2>&1
	trap 'die "command failed at line ${LINENO}"' ERR
	load_operator_env
	require_install_inputs
	log "Creating the lantern account."
	ensure_user
	save_operator_env
	assert_checkout
	log "Installing operating system packages."
	install_os_packages
	log "Setting the host timezone to UTC."
	timedatectl set-timezone UTC
	log "Opening SSH, HTTP, and HTTPS in the host firewall."
	configure_ufw
	assert_dns
	log "Installing Node.js and pnpm."
	install_node
	install_pnpm
	install_journal_limits
	log "Preparing service environment files."
	ensure_runtime_env
	log "Configuring local PostgreSQL."
	install_postgres
	configure_database
	log "Installing the git receiver and service units."
	install_git_receiver
	seed_bare_repository
	chown_bare_repository
	install_units
	log "Building the deployment branch and switching to it after the build succeeds."
	deploy_checked_out_release
	log "Configuring nginx and the certificate."
	configure_nginx
	if [[ -L /opt/lantern/current ]]; then
		systemctl enable --now lantern-backup.timer
		ln -sfn /opt/lantern/current/packages/runwisp/node_modules/.bin/runwisp /usr/local/bin/runwisp
	fi
	wait_public
	log "Lantern answers on https://${APP_HOST}/admin."
}

main "$@"
