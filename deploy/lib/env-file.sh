# shellcheck shell=bash

# Assignments are stored as KEY="value" or KEY='value'. Read them as data.
# Never eval or source. One matching quote pair is removed; nothing else is.
strip_env_quotes() {
	local value="$1"
	local mark="${value:0:1}"
	if [[ ${#value} -ge 2 && ( "$mark" == '"' || "$mark" == "'" ) && "${value: -1}" == "$mark" ]]; then
		value="${value:1:$((${#value} - 2))}"
	fi
	printf '%s' "$value"
}

load_env_file() {
	local file="$1"
	local line key value
	[[ -f "$file" && ! -L "$file" ]] || return 1
	while IFS= read -r line || [[ -n "$line" ]]; do
		[[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
		key="${line%%=*}"
		value="$(strip_env_quotes "${line#*=}")"
		printf -v "$key" '%s' "$value"
		export "$key"
	done <"$file"
}
