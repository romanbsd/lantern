# Eve self-hosting notes

Pinned for the Lantern Eve fleet control plane:

| Component       | Version / path                                          |
| --------------- | ------------------------------------------------------- |
| Eve             | `^0.66.1` / locked `0.66.3` (`apps/eve-marketing-team`) |
| RunWisp         | `0.16.3` (`@lantern/runwisp` dependency)                |
| RunWisp OpenAPI | checked in at `packages/runwisp/openapi.json`           |
| Worker bind     | `127.0.0.1` + stable TCP ports `20200`–`20207`          |
| RunWisp control | Unix socket `/run/lantern/runwisp.sock`, `User=lantern` |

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

## Restart / Workflow caveats

`scripts/start-eve-worker` uses `exec` so SIGTERM reaches Eve.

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
Before an Eve version rollout, stop leasing new Eve-backed work, drain or
explicitly cancel active turns, deploy all role bundles together, then let
Lantern reconcile unfinished authoritative runs into fresh Eve sessions. Never
delete or rewrite authoritative Lantern run, evidence, budget, or audit data to
make an old Eve workflow replay.

## Host assumptions

- Ubuntu/Debian VPS, Node compatible with Eve `0.66.3`, `pnpm` workspace.
- Secrets in root-owned env files under `/etc/lantern/eve-workers/`.
- One shared Workflow database if/when enabled (`WORKFLOW_QUEUE_NAMESPACE=eve`
  unless the pinned Eve docs remove it).
