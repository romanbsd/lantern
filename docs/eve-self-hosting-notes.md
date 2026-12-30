# Eve self-hosting notes

Pinned for the Lantern Eve fleet control plane:

| Component       | Version / path                                             |
| --------------- | ---------------------------------------------------------- |
| Eve             | `^1.31.0` / locked `1.31.0` (`apps/eve-marketing-team`)    |
| RunWisp         | `^1.15.0` (locked `1.15.0`, `@lantern/runwisp` dependency) |
| RunWisp OpenAPI | checked in at `packages/runwisp/openapi.json`              |
| Worker bind     | `127.0.0.1` + stable TCP ports `20200`–`20207`             |
| RunWisp control | Unix socket `/run/lantern/runwisp.sock`, `User=lantern`    |

## Unix sockets

**Use Unix sockets for RunWisp control.** The daemon binds a `0600` socket;
local clients authenticate via filesystem permissions and `SO_PEERCRED` (same
UID). Lantern and `eve-fleet` should prefer the socket over password HTTP.

**Do not bind Eve worker HTTP to a Unix socket.** `eve start` only supports
`--host` / `--port`. The Eve TypeScript client and
`LANTERN_EVE_AGENT_HOSTS_JSON` require `http:`/`https:` origins.

## Desired-state ownership (implemented deviations)

Locked decisions that supersede earlier draft wording:

| Draft assumption                        | Implemented                                                                                        |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Payload collection as fleet SoT         | **No** — Lantern PostgreSQL `eve_fleet_agents` is canonical; Payload is view + command relay only  |
| First fleet = secretary/accountant/…    | **No** — first fleet is the eight existing marketing roles on ports `20200`–`20207`                |
| Unix socket for Eve HTTP                | **No** — Eve stays TCP loopback; Unix socket is RunWisp control only (`/run/lantern/runwisp.sock`) |
| Per-role `lantern-eve-marketing@` units | **Removed** — only `lantern-runwisp.service`                                                       |
| Hand-maintained `fleet.toml` as SoT     | **No** — generated TOML from DB; `eve-fleet` is recovery CLI only                                  |

## RunWisp 1.0 supervisor semantics

- **`runwisp reload` never starts a stopped service.** It reconciles definitions
  only; 1.0 warns when an `autostart = true` service is left stopped and points
  at `runwisp restart <service>`. Lantern's reconcile detects a stopped role
  through its Eve HTTP health probe and records a failed reconcile rather than
  reporting `applied`, so recovery is the operator `agent.restart` command
  (Payload Agents view), which issues
  `POST /api/tasks/<service>/restart`.
- **Do not run `runwisp service install`.** That command's 1.0 behavior — a
  stable Web UI password plus a `0600` drop-in carrying the invoking shell's
  `RUNWISP_*` environment — applies only to systemd/launchd units it writes.
  Lantern ships `deploy/systemd/lantern-runwisp.service` running `runwisp daemon`
  directly, and runs its own container entrypoint, so `service install` would
  add a second supervisor and bake an unreviewed environment into a drop-in.
- **`[daemon] check_updates = false`** is set in the checked-in root config.
  RunWisp 1.0 polls `concierge.runwisp.com` by default; Lantern pins and reviews
  releases explicitly, so the production daemon stays offline.
- **`GET /api/tasks/{taskName}/runs` was removed in 1.0.** Run history is read
  through `GET /api/runs?taskName=<name>`. `packages/runwisp/src/client.ts`
  uses the new path, and `packages/runwisp/openapi.json` is the 1.0.1 spec
  (`runwisp openapi`) captured from the installed binary.

## Restart / Workflow caveats

Before upgrading to Eve 1.31 and Workflow Postgres 5.9, drain all workers
and back up the database. Run `node scripts/prepare-eve-workflow.mjs --role-isolation` with the operator
migration connection in `DATABASE_URL` before starting the new workers. The policy manifest now covers run
delivery leases, lock calls, application-scoped locks and rate limits,
start-hook decisions and retention markers. Preparation refuses to claim
existing unowned decisions or markers. Investigate those rows with the fleet
stopped. Never infer their owner from the worker that happens to start first.

Keep the old binaries and matching backup together. A healthy role process
alone cannot verify replay of an older in-flight workflow.

The bounded local mid-turn drill
reproduces non-completion within 60 seconds after process replacement on
Eve 0.77.0's local Workflow world. It records one fixture effect and reattaches
the same session without replay. This is not a diagnosis of the cause or a
PostgreSQL/RunWisp recovery certificate. Drain active turns before replacement;
ordinary fixture continuity and healthy processes do not close W02.

W02c adds a pinned shutdown patch
that awaits Workflow closure before exit. The authenticated PostgreSQL fixture
now proves same-session local recovery with one checkpoint effect. Production
world selection is unchanged; native RunWisp/binding/accounting proof remains
required. The graceful persistent proof is not the interrupted local-world test.

`scripts/start-eve-worker` execs the built `.output/server/index.mjs` directly,
with explicit loopback/port and role environment. It refuses a missing build.
RunWisp must supervise the actual server, not `eve start`'s CLI/child tree:
the W02h native experiments repeatedly observed stopped exit `-1` and truncated
drains through that tree. The direct server recorded expected SIGTERM exit `143`
and clean retained logs. This is disposable Ubuntu proof, not production recovery
certification.

W02d provides an explicit, serialized
preparation command using the common database and a pinned queue-ownership patch.
It prevents upstream bootstrap/startup from adopting or deleting Lantern's
pg-boss jobs. Fleet world selection remains unchanged pending authenticated
interruption and native fleet/accounting proof.

W02e adds opt-in role storage policies,
an SDK-loadable adapter and fail-closed recovery, locally accepted at `065fdc6`.
Its PostgreSQL/instance proof
does not yet certify interrupted Eve HTTP sessions or the native fleet.

Graceful stop on generated services is `15s`. That does not by itself guarantee
Workflow queue lock release on mid-turn restart (historical Eve /
`@workflow/world-postgres` issue). Before declaring Postgres Workflow production
ready:

1. Run a long turn.
2. Restart the RunWisp service for that worker.
3. Confirm resume within an agreed bound.
4. Never auto-unlock Workflow jobs from `eve-fleet sync`.

Until that mid-turn test passes on the pinned Eve build, keep each role's
durable Workflow world on its own `.eve/.workflow-data` path (or the equivalent
bind-mounted state directory) — not a shared filesystem world across roles.

Eve workflow step identities include the installed Eve version. The 0.64.1
upgrade correctly rejected replay of a local 0.61.1 fixture log as divergent,
and the 0.66.3 upgrade did the same to the 0.64.1 fixture log
(`step//eve@0.64.1//createSessionStep` versus
`step//eve@0.66.3//createSessionStep`). Local development workflow state under
`.eve/.workflow-data` is disposable and can be cleared; there is nothing to
preserve there.
Before the 0.67.2 → 0.70.0 rollout, stop leasing new Eve-backed work and
drain or explicitly cancel active turns before replacing the role bundles.
Eve 0.69.0 rejects session handoff across this upgrade boundary. Eve 0.75.0
uses a new checkpoint version, so a session also cannot hand off to a
deployment that is still on 0.74. An active Lantern Eve binding resumes its
existing session ID, so replacing its only owning deployment mid-turn can
strand it. Deploy all eight role bundles together after the drain, then
verify `eve-fleet health` and a fresh scoped fixture turn. Never delete or
rewrite authoritative Lantern run, evidence, budget, or audit data to make
an old Eve workflow replay.

## Host assumptions

- Ubuntu/Debian VPS, Node compatible with the pinned Eve `1.31.0`, `pnpm` workspace.
- Secrets in root-owned env files under `/etc/lantern/eve-workers/`.
- One shared Workflow database if/when enabled (`WORKFLOW_QUEUE_NAMESPACE=eve`
  unless the pinned Eve docs remove it).
