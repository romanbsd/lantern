# Eve fleet operations

Lantern operates the eight Eve marketing-role workers under **one** RunWisp
daemon. Desired state lives in Lantern PostgreSQL (`eve_fleet_agents`). Payload
is an authenticated Agents UI and command relay only — it does not own fleet
persistence.

## Ownership

| Concern                    | Owner                                            |
| -------------------------- | ------------------------------------------------ |
| Desired worker definitions | Lantern PostgreSQL `eve_fleet_agents`            |
| Process lifecycle          | RunWisp                                          |
| Agent/session execution    | Eve                                              |
| Operator UI / commands     | Lantern CMS → `OperatorCommandService`           |
| Durable Workflow state     | PostgreSQL Workflow world (when enabled)         |
| Transport routing          | XMPP gateway (consumes generated endpoints JSON) |

## First fleet

Roles (ports `20200`–`20207`):

`director`, `researcher`, `growth-analyst`, `aso-release-manager`,
`content-strategist`, `creative-producer`, `quality-compliance-editor`,
`lifecycle-manager`

RunWisp service names: `eve-<key>`.

The generated service command execs `scripts/start-eve-worker`, which execs each
role's built `.output/server/index.mjs` (not the Eve CLI). Build the release before
starting the fleet; a missing entrypoint is a startup error. Role, loopback host
and port are supplied explicitly. Expected SIGTERM shutdown exits `143`; a
`stopped` status alone does not prove a clean drain. Inspect worker logs too.

Compose packaging uses the same model: one `runwisp` service, worker
`network_mode: service:runwisp` for loopback Eve HTTP, one
`eve-workflow-data` volume for all role `.eve` state, and `eve-fleet sync`
after migrate/provision (`docker-compose.yml`).

## Normal operator path

1. Open `/agents`. The legacy `/admin/agents` URL redirects here.
2. Inspect process state + Eve HTTP health.
3. Start / stop / restart through authorized commands (service name is derived
   server-side; never accepted from the browser).
4. Edit metadata or runtime fields on the agent Configuration tab. Payload
   remains available at `/admin` for content and collection management.
5. Runtime-affecting edits increment `desiredRevision` and reconcile the full
   fleet under a PostgreSQL advisory lock.

## Recovery CLI (`eve-fleet`)

Use when Payload is unavailable. Reads the same Lantern DB desired state.

```bash
eve-fleet validate
eve-fleet sync
eve-fleet doctor
eve-fleet status
eve-fleet health
eve-fleet health director
eve-fleet logs director
```

Exit codes for `health`: `0` all healthy, `1` unhealthy worker, `2` tooling error.

## RunWisp access

- **Control socket (preferred):** `/run/lantern/runwisp.sock`
  - Same UID as the daemon (`User=lantern`)
  - No password; `SO_PEERCRED` gated
- **HTTP UI:** `127.0.0.1:9477` via SSH tunnel only — never public
- Lantern server uses `LANTERN_RUNWISP_SOCKET`

### RunWisp 1.0 supervisor behavior

- `runwisp reload` reconciles definitions and **never starts a stopped
  service**. Bring a role back with the operator `agent.restart` action, which
  issues `POST /api/tasks/<service>/restart`. A stopped role fails the reconcile
  health probe, so reconcile records `failed` instead of `applied`.
- Do not run `runwisp service install`. Lantern's own
  `lantern-runwisp.service` starts `runwisp daemon` directly, so that command
  would only add a second unit plus an environment drop-in. See
  [eve-self-hosting-notes.md](eve-self-hosting-notes.md).
- Roles report their `processState` from the latest run, because RunWisp 1.0
  exposes no supervisor state field: `running` while a run is live, `stopped`
  after a clean exit or an operator/daemon stop, `fatal` once the supervisor has
  spent its restart attempts (run `endReason = "start_failed"`, which RunWisp
  logs as `marked FATAL`), and `restarting` while it sits between attempts. A
  role declared but never started has no run history and reads `unknown`.

## Generated artifacts (no secrets)

- `/etc/runwisp/conf.d/eve-workers.toml`
- `/opt/lantern/current/var/eve-fleet/endpoints.json`
- `/opt/lantern/current/var/eve-fleet/agent-hosts.json`

Point the lantern worker at hosts with:

```bash
LANTERN_EVE_AGENT_HOSTS_JSON_FILE=/opt/lantern/current/var/eve-fleet/agent-hosts.json
```

## systemd

```bash
systemctl enable --now lantern-runwisp.service
systemctl enable --now lantern-worker.service
```

`lantern-worker` wants `lantern-runwisp` so Eve roles are supervised before the
worker routes work. There is no per-role Eve systemd unit.

## Troubleshooting

| Symptom                     | Check                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| Supervisor unreachable      | Socket path, UID match, `systemctl status lantern-runwisp`                                   |
| Port already occupied       | `eve-fleet doctor`; unique `port` in DB                                                      |
| Eve health fails            | `curl -sf http://127.0.0.1:<port>/eve/v1/health`                                             |
| Invalid RunWisp config      | `eve-fleet validate`; failed reconcile leaves live TOML untouched                            |
| Drift (`desired ≠ applied`) | `lastReconcileError` on agent; run `agent.reconcile` / `eve-fleet sync`                      |
| Turn stuck after restart    | See [eve-self-hosting-notes.md](eve-self-hosting-notes.md); do not auto-unlock Workflow jobs |
| Missing secret              | `/etc/lantern/eve-workers/<key>.env`                                                         |

### Researcher provider secret

For UnifAPI market research, the enabled application's integration connection
must reference an environment name present only in
`/etc/lantern/eve-workers/researcher.env`, for example:

```bash
UNIFAPI_API_KEY=replace-with-provider-key
```

`UNIFAPI_API_KEY_FILE=/run/secrets/unifapi` is also supported. Restart the
researcher after changing its secret file. The connection must be
application-scoped and grant `market.research.public_data` plus
`unifapi.public_data.read`; a key in the process environment alone grants no
authority.

## Security rules

- Never send RunWisp credentials or the socket path to browser bundles.
- Never expose a generic RunWisp proxy.
- Eve workers bind `127.0.0.1` only.
- Eve HTTP is TCP loopback; Unix sockets are for RunWisp control only.
