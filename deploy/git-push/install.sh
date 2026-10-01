#!/usr/bin/env bash
set -euo pipefail

# Run once (and after reviewed deployment-tool changes) on the native host.
[[ "$(id -u)" == 0 ]] || { echo 'Run as root' >&2; exit 1; }
source_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
id lantern >/dev/null || { echo 'Create the lantern service user first' >&2; exit 1; }
lantern_shell="$(getent passwd lantern | cut -d: -f7)"
case "$lantern_shell" in
  */nologin|*/false) echo 'Git-over-SSH requires a command-capable lantern login shell; lock its password and use only the forced key' >&2; exit 1 ;;
esac
[[ -f /etc/lantern/deploy.env ]] || { echo 'Configure /etc/lantern/deploy.env first' >&2; exit 1; }
[[ "$(stat -c '%U:%G %a' /etc/lantern/deploy.env)" == 'root:lantern 640' ]] || {
  echo 'deploy.env must be root:lantern 0640' >&2; exit 1;
}
[[ ! -L /etc/lantern/deploy.env ]] || { echo 'deploy.env must not be a symlink' >&2; exit 1; }
for config in /etc/lantern/server.env /etc/lantern/worker.env /etc/lantern/cms.env \
  /etc/lantern/eve-fleet.env /etc/runwisp/runwisp.toml; do
  [[ -f "$config" ]] || { echo "Missing host configuration: $config" >&2; exit 1; }
done
for command in git flock sudo visudo node pnpm python3 pg_dump age; do
  command -v "$command" >/dev/null || { echo "Missing prerequisite: $command" >&2; exit 1; }
done
[[ "$(/usr/bin/node --version)" == v26.* ]] || { echo '/usr/bin/node must be Node 26 for the systemd units' >&2; exit 1; }
[[ "$(pnpm --version)" == 12.6.0 ]] || { echo 'pnpm 12.6.0 is required' >&2; exit 1; }
install -d -o lantern -g lantern -m 0750 /opt/lantern /opt/lantern/releases
install -d -o root -g root -m 0755 /var/lib/lantern-git
install -d -o lantern -g lantern -m 0750 /var/lib/lantern
install -d -o root -g root -m 0755 /usr/local/lib/lantern-deploy
install -o root -g root -m 0755 "$source_root/deploy/git-push/publish" /usr/local/lib/lantern-deploy/publish
install -o root -g root -m 0755 "$source_root/deploy/git-push/restart" /usr/local/sbin/lantern-deploy-restart
install -o root -g root -m 0755 "$source_root/deploy/git-push/git-shell" /usr/local/sbin/lantern-deploy-git-shell
install -o root -g root -m 0755 "$source_root/deploy/git-push/pre-receive" /usr/local/lib/lantern-deploy/pre-receive
install -o root -g root -m 0755 "$source_root/deploy/git-push/post-receive" /usr/local/lib/lantern-deploy/post-receive
install -o root -g root -m 0755 "$source_root/deploy/git-push/publish" /usr/local/bin/lantern-publish
sudoers_tmp="$(mktemp)"
trap 'rm -f "$sudoers_tmp"' EXIT
cp "$source_root/deploy/git-push/sudoers" "$sudoers_tmp"
visudo -cf "$sudoers_tmp" >/dev/null
install -o root -g root -m 0440 "$sudoers_tmp" /etc/sudoers.d/lantern-deploy
bare=/var/lib/lantern-git/lantern.git
if [[ ! -d "$bare" ]]; then
  git init --bare "$bare"
fi
git --git-dir="$bare" config receive.denyNonFastForwards true
git --git-dir="$bare" config receive.denyDeletes true
git --git-dir="$bare" config gc.auto 0
chown -R lantern:lantern "$bare/objects" "$bare/refs"
if [[ -d "$bare/logs" ]]; then
  chown -R lantern:lantern "$bare/logs"
fi
install -o root -g root -m 0755 "$source_root/deploy/git-push/pre-receive" "$bare/hooks/pre-receive"
install -o root -g root -m 0755 "$source_root/deploy/git-push/post-receive" "$bare/hooks/post-receive"
chown root:lantern "$bare" "$bare/config"
chown root:root "$bare/hooks"
chmod 0750 "$bare"
chmod 0755 "$bare/hooks"
chmod 0640 "$bare/config"
# Git refuses even to read hooks from a repository owned by another UID.
# Trust this one root-controlled receiver for the lantern account, not '*'.
if ! sudo -u lantern -H git config --global --get-all safe.directory | grep -Fxq "$bare"; then
  sudo -u lantern -H git config --global --add safe.directory "$bare"
fi
sudo -u lantern -H git --git-dir="$bare" rev-parse --git-dir >/dev/null
for unit in lantern-runwisp lantern-cms lantern-worker lantern-server lantern-backup lantern-recovery-drill; do
  install -o root -g root -m 0644 "$source_root/deploy/systemd/$unit.service" "/etc/systemd/system/$unit.service"
done
install -o root -g root -m 0644 "$source_root/deploy/systemd/lantern-backup.timer" /etc/systemd/system/lantern-backup.timer
systemctl daemon-reload
echo 'Installed Git receiver and systemd units. Add a restricted SSH key, then push master.'
