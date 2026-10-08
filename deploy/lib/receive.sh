# shellcheck shell=bash

install_units() {
	local unit
	for unit in lantern-runwisp lantern-cms lantern-worker lantern-server lantern-backup lantern-recovery-drill; do
		install -o root -g root -m 0644 \
			"${SOURCE_ROOT}/deploy/systemd/${unit}.service" \
			"/etc/systemd/system/${unit}.service"
	done
	install -o root -g root -m 0644 \
		"${SOURCE_ROOT}/deploy/systemd/lantern-backup.timer" \
		/etc/systemd/system/lantern-backup.timer
	systemctl daemon-reload
}

install_git_receiver() {
	local source_root="$SOURCE_ROOT"
	local wrapper
	install -o root -g root -m 0755 \
		"$source_root/deploy/lib/atomic-release.sh" \
		/usr/local/lib/lantern-deploy/atomic-release.sh
	install -o root -g root -m 0755 \
		"$source_root/deploy/lib/env-file.sh" \
		/usr/local/lib/lantern-deploy/env-file.sh
	install -o root -g root -m 0755 \
		"$source_root/deploy/git-push/publish" /usr/local/lib/lantern-deploy/publish
	# A wrapper keeps BASH_SOURCE inside lantern-deploy, next to the helpers.
	# Copying publish to /usr/local/bin would hide those helpers.
	wrapper="$(mktemp)"
	cat >"$wrapper" <<'EOF'
#!/usr/bin/env bash
exec /usr/local/lib/lantern-deploy/publish "$@"
EOF
	install -o root -g root -m 0755 "$wrapper" /usr/local/bin/lantern-publish
	rm -f "$wrapper"
	install -o root -g root -m 0755 \
		"$source_root/deploy/git-push/restart" /usr/local/sbin/lantern-deploy-restart
	install -o root -g root -m 0755 \
		"$source_root/deploy/git-push/git-shell" /usr/local/sbin/lantern-deploy-git-shell
	local sudoers
	sudoers="$(mktemp)"
	cp "$source_root/deploy/git-push/sudoers" "$sudoers"
	visudo -cf "$sudoers" >/dev/null
	install -o root -g root -m 0440 "$sudoers" /etc/sudoers.d/lantern-deploy
	rm -f "$sudoers"
	local bare=/var/lib/lantern-git/lantern.git
	if ! git --git-dir="$bare" rev-parse --is-bare-repository >/dev/null 2>&1; then
		[[ ! -e "$bare" ]] || die "${bare} exists and is not a bare git repository."
		git init --bare "$bare"
	fi
	git --git-dir="$bare" config receive.denyNonFastForwards true
	git --git-dir="$bare" config receive.denyDeletes true
	git --git-dir="$bare" config gc.auto 0
	install -o root -g root -m 0755 \
		"$source_root/deploy/git-push/pre-receive" "$bare/hooks/pre-receive"
	install -o root -g root -m 0755 \
		"$source_root/deploy/git-push/post-receive" "$bare/hooks/post-receive"
	chown root:lantern "$bare" "$bare/config"
	chown root:root "$bare/hooks"
	chmod 0750 "$bare"
	chmod 0755 "$bare/hooks"
	chmod 0640 "$bare/config"
	local configured=""
	configured="$(sudo -u lantern -H git config --global --get-all safe.directory || true)"
	if ! printf '%s\n' "$configured" | grep -Fxq "$bare"; then
		sudo -u lantern -H git config --global --add safe.directory "$bare"
	fi
	install_deploy_key
}

chown_bare_repository() {
	local bare=/var/lib/lantern-git/lantern.git
	chown -R lantern:lantern "$bare/objects" "$bare/refs"
	if [[ -d "$bare/logs" ]]; then
		chown -R lantern:lantern "$bare/logs"
	fi
	sudo -u lantern -H git --git-dir="$bare" rev-parse --git-dir >/dev/null
}

seed_bare_repository() {
	local bare=/var/lib/lantern-git/lantern.git
	if git --git-dir="$bare" rev-parse --verify refs/heads/master >/dev/null 2>&1; then
		log "Keeping the existing deployment branch."
		return 0
	fi
	local sha
	sha="$(git -C "$SOURCE_ROOT" rev-parse --verify HEAD)"
	git --git-dir="$bare" fetch "$SOURCE_ROOT" HEAD:refs/heads/master
	log "Seeded the deployment branch at ${sha}."
}

install_deploy_key() {
	local auth="/var/lib/lantern/.ssh/authorized_keys"
	local line
	[[ -n "${DEPLOY_PUBLIC_KEY:-}" ]] || return 0
	install -d -o lantern -g lantern -m 700 /var/lib/lantern/.ssh
	touch "$auth"
	chown lantern:lantern "$auth"
	chmod 600 "$auth"
	grep -Fq "$DEPLOY_PUBLIC_KEY" "$auth" && return 0
	line="command=\"/usr/local/sbin/lantern-deploy-git-shell\",restrict ${DEPLOY_PUBLIC_KEY}"
	printf '%s\n' "$line" >>"$auth"
}

deploy_checked_out_release() {
	local bare=/var/lib/lantern-git/lantern.git
	local tip checkout
	tip="$(git --git-dir="$bare" rev-parse refs/heads/master)"
	checkout="$(git -C "$SOURCE_ROOT" rev-parse HEAD)"
	if [[ "$checkout" != "$tip" ]]; then
		log "Checkout is ${checkout}. Deploying bare master ${tip}."
	else
		log "Deploying ${tip}."
	fi
	sudo -u lantern -H /usr/local/bin/lantern-publish "$tip"
}
