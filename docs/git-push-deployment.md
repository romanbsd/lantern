# Native Git-push deployment

This is a single-host Ubuntu path: Nginx, Lantern's four systemd services,
PostgreSQL/pgvector, the Git receiver, and release directories run on the same
VPS. Docker remains a disposable rehearsal option. A push to a dedicated
`master` remote builds and promotes the exact commit, not the operator's dirty
worktree.

The receiver adapts CompCRM's bare-repository, restricted SSH command,
serialized release build, atomic symlink, and health/rollback pattern. Lantern
adds pinned submodules, an encrypted two-database backup, control and Payload
migrations, queue and role setup, RunWisp sync, and native preflight. It does
not copy CompCRM's NVM/Bun vendor checkout or its service topology.

## Bootstrap once on the VPS

Complete [VPS prerequisites](VPS_DEPLOYMENT.md): create the `lantern` account
with home `/var/lib/lantern`, a command-capable `/bin/sh` login shell, and a
locked password. The forced-key Git receiver cannot work with `nologin`.
Install Node 26 at `/usr/bin/node`, pnpm 12.6.0, Python 3 with
`venv`, Git, PostgreSQL plus pgvector and client tools, `age`, `sudo`, and
Nginx. Create the local databases/roles and the service environment files,
`/etc/lantern/eve-fleet.env`, per-role Eve secret files, and
`/etc/runwisp/runwisp.toml`. Configure reviewed Nginx/TLS separately; pushes
never rewrite proxy configuration. The database URLs should address
`127.0.0.1` on this first single-host deployment.

Copy `deploy/git-push/deploy.env.example` to `/etc/lantern/deploy.env`, replace
all placeholders, and set owner `root:lantern`, mode `0640`. This file contains
shell assignments; never commit real credentials or enable shell tracing.
Configure an `age` recipient and preferably off-host
`LANTERN_BACKUP_S3_URI`. The deploy refuses to migrate if its encrypted backup
of both databases fails. Ensure enough local and remote backup capacity.

From a reviewed checkout on the VPS, run as root:

```sh
sudo bash deploy/git-push/install.sh
```

This installs root-owned helpers and hooks, `/var/lib/lantern-git/lantern.git`,
systemd units, and a narrow sudo rule to restart Lantern's units. Rerun after
reviewing helper or unit changes; a code push cannot replace root-owned
deployment controls. The installer does not provision the OS, database,
secrets, DNS, TLS, or start an unconfigured service.
It registers only this root-owned bare repository in the `lantern` account's
Git `safe.directory` list; it never sets wildcard trust.

Add a dedicated SSH public key to `/var/lib/lantern/.ssh/authorized_keys`
(owned by `lantern`, directory `0700`, file `0600`) with this prefix:

```text
command="/usr/local/sbin/lantern-deploy-git-shell",restrict
```

The wrapper allows only `git-receive-pack` for the one bare repository. Treat
the private key as a production deploy credential: the account has release
write access and reads the Lantern group-owned environment. Use a separate
UID/host if that trust boundary must be stronger.

From the developer machine:

```sh
git remote add production lantern@YOUR_VPS:/var/lib/lantern-git/lantern.git
git push production master:master
```

Only one fast-forward `master` update is accepted. Deletion, other refs, and
force pushes are rejected before the ref changes. The VPS must be able to
fetch pinned submodules non-interactively. Preparation uses the frozen pnpm
lockfile, pinned Python requirement, and a staging directory. It then backs
up both databases, applies migrations and queue/role setup, switches
`/opt/lantern/current`, restarts the native services, synchronizes the Eve
fleet, and runs the private [G2 preflight](g2-production-proofing.md).

## Observe, retry, recover

Read `/var/lib/lantern/deploy-status` (`sha`, `outcome`, `phase`, UTC time),
`readlink -f /opt/lantern/current`, and `journalctl` for `lantern-server`,
`lantern-worker`, `lantern-cms`, and `lantern-runwisp`. A healthy release has
`outcome=succeeded` and `phase=healthy`. The status file contains no secrets.

Git's `post-receive` hook runs after the branch update. Git may report a
successful push even if deployment failed. Never infer deployment success
from push exit status alone. After fixing a transient failure, retry the
accepted branch tip on the VPS as `lantern`:

```sh
/usr/local/bin/lantern-publish "$(git --git-dir=/var/lib/lantern-git/lantern.git rev-parse refs/heads/master)"
```

This uses the same lock. A new commit and push is the normal path for a code
fix. On failed activation the deploy restores the previous code link,
restarts and rechecks it, and records either `rolled_back` or
`rollback_unhealthy`. It never automatically restores PostgreSQL: a
forward-only migration may already have committed. If the previous code is
incompatible with the newer schema, treat that as an incident and follow the
reviewed database restore procedure. First deployment has no previous release
and requires operator repair if activation fails. Old releases and backups are
not automatically pruned; apply reviewed retention after recovery is proven.

After a healthy deploy, visit `/admin`, sign in, and load a database-backed
dashboard. Complete the real G2 drill separately. Private readiness does not
prove public TLS, live providers, publication/compensation, or VPS provenance.
