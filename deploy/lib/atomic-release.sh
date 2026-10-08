# Release promotion helpers. A live symlink moves only after the caller
# decides the target is ready. These functions do not build or migrate.

assert_release_ready() {
	local destination="$1"
	local sha="$2"
	[[ -f "$destination/.release-ready" ]] || return 1
	grep -Fxq "sha=$sha" "$destination/.release-ready"
}

# Drop a directory that never finished building. Never delete the tree
# the live symlink already resolves to.
discard_incomplete_release() {
	local destination="$1"
	local live="${2:-}"
	[[ -d "$destination" ]] || return 0
	[[ -f "$destination/.release-ready" ]] && return 0
	if [[ -n "$live" && "$destination" == "$live" ]]; then
		return 0
	fi
	rm -rf -- "$destination"
}

# Replace a symlink with rename(2). mv -T is required so a symlink to a
# directory is replaced instead of moving the new link inside that directory.
atomic_switch() {
	local current="$1"
	local target="$2"
	local next="${current}.next.$$"
	[[ -d "$target" ]] || return 1
	if [[ -e "$current" && ! -L "$current" ]]; then
		return 1
	fi
	ln -s "$target" "$next" || return 1
	if ! mv -Tf "$next" "$current"; then
		rm -f -- "$next"
		return 1
	fi
}
