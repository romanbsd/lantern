# shellcheck shell=bash

# Assignments are stored as KEY="value". Read them as data. Never eval or source.
load_env_file() {
	local file="$1"
	local line key value
	[[ -f "$file" && ! -L "$file" ]] || return 1
	while IFS= read -r line || [[ -n "$line" ]]; do
		[[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
		key="${line%%=*}"
		value="${line#*=}"
		if [[ "$value" == \"*\" ]]; then
			value="${value:1:$((${#value} - 2))}"
		fi
		printf -v "$key" '%s' "$value"
		export "$key"
	done <"$file"
}
