# Reproduce an in-flight Eve restart

This is a **local process drill**, not a native RunWisp, PostgreSQL Workflow,
Lantern run/budget/audit, external-provider or production recovery certificate.
W02 remains open. Ordinary session continuity is not mid-turn recovery.

## Run the drill

```sh
node scripts/eve-restart-drill.mjs
# Establish that the checkpoint/gate fixture completes without a restart:
node scripts/eve-restart-drill.mjs --control
```

Use Node 26 and the installed workspace dependencies on a Unix host. The drill
needs loopback socket access. It does not read `.env`, inherit provider keys,
touch a live fleet, send a replacement turn or unlock Workflow jobs.

It copies the deterministic fixture into a newly owned temporary directory,
builds it, starts the real pinned Eve HTTP host, and creates a scoped session.
The agent completes a local checkpoint tool, then blocks the next model step.
The drill stops only its spawned process group, escalates to SIGKILL after two
seconds if needed, starts the same built host with the same workflow directory,
releases the fixture gate, and reattaches the original session. This is a
deliberate interrupted-stop test, not proof of a successful graceful drain.

Success requires the original completion text, a `session.completed` or
`session.waiting` boundary, no failure
event, and exactly one checkpoint effect belonging to the same application and
session. A timeout, missing output, duplicate effect or foreign scope exits
nonzero. No billed or real external action is simulated by an idempotent stub:
the fixture effect records every actual tool invocation.
The control uses another fresh directory/session and skips process replacement;
its success must never be represented as a passing restart drill.

## Inspect the result

The final JSON line gives the owned directory. It retains `report.json`,
`host.log`, `effects.jsonl`, and the isolated Workflow data for diagnosis.
Do not publish whole Workflow directories or reuse them as production state.
They contain fixture identifiers and messages, not provider credentials.
The process is stopped after success or failure; artifacts are retained.

Observed on 2026-10-12 with Eve 0.76.3, and reproduced with 0.77.0:

- The checkpoint executed once and the host restarted.
- The reattached stream replayed the original events through the next
  `step.started`; it did not produce terminal completion within 60 seconds.
- The drill exited nonzero. The ordinary continuity evaluation passed on 0.77.0.
- The independent no-restart control passed on 0.77.0, including the exact
  output, a `session.waiting` boundary and one effect. The corrected restart
  checker still timed out before either completion boundary.

The evidence does **not** establish a lock bug, failure of PostgreSQL Workflow,
or that a longer lease/wait cannot recover. Increasing timeouts or sending a new
turn is not a substitute for establishing the supported recovery mechanism.

## Follow-on acceptance

Investigate the supported startup/recovery behavior for the installed Workflow
world with an exact session/run trace. Keep the fixture effect counter intact.
Then exercise the production Lantern binding and durable audit through the
native Ubuntu/RunWisp restart path, independently counting external effects and
budget settlement. Only that integrated outcome may close W02.

[W02b](slice-w02b-authenticated-compiled-restart.md) adds authenticated compiled
controls. That mode also shows bounded restart non-completion; it does not
justify switching the production launcher or bypassing authentication.

Eve is aligned at `^0.77.0` in the three runtime workspace packages and the root
development-tool dependency. The release-age
exception names only that exact new version. Drain existing sessions before
changing deployed Eve versions; this drill never attempts cross-version replay.

## Code acceptance

Accepted source: `a4aa298794d3c4f14e6eb0715dfe20a353e47cb6`.
Configured OCR completed original coverage and committed corrections; the final
correction review is clean. Stable build, 512 PostgreSQL tests, 4,022 main tests
and 23 VCR tests passed. The main suite retains 92 expected skips. The ignored
local report records `acceptance: true`:
`.lantern-dev/validation-suite-3ec4aabf-f75d-4b94-b116-5ac37264d442/report.json`.

This accepts the diagnostic and dependency changes, **not recovery readiness**.
The independent control passes, including with `TMPDIR` unset; the actual
restart still fails to finish within the bound. No delivery target or production
gate closed in W02a. Next-wave delivery remains 1/8 targets closed.
