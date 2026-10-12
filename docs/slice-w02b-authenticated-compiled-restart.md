# Diagnose compiled-host restart without weakening authentication

W02b extends the isolated W02a diagnostic. It does **not** close W02 or change
the production launcher, RunWisp, application authorization, or Workflow world.

## Run the paired checks

```sh
node scripts/eve-restart-drill.mjs --control --compiled-world
node scripts/eve-restart-drill.mjs --compiled-world
```

The compiled mode omits `EVE_DEV`. Eve's built-in `httpBasic` authenticates the
fixture client with a fresh disposable password. The password is passed only
to the running child and client, not the build process, reports, or source.
Health remains public. Both anonymous and incorrect-password session creation
must return 401 before the authorized turn starts, and again after restart.
The existing development-mode evaluation retains Eve's `localDev` policy.
Basic admission is not application/session ownership authorization; this is a
single-application disposable fixture, not a production authentication design.

Both modes explicitly pin the owned Workflow data directory and queue delivery
URL to their own IPv4 listener. They do not discover another host, unlock jobs,
send a replacement message, or extend the 60-second completion bound.

## Observed behavior on Eve 0.77.0, 2026-10-12

- The authenticated compiled no-restart control completed with the exact output,
  `session.waiting`, and one checkpoint effect.
- The compiled restart passed its authorization checks, but the original session
  replayed only through the second `step.started` and timed out with one effect.
- Pinning the queue URL did not establish recovery. Development and compiled
  local-world modes have now both shown bounded non-completion.
- Ordinary continuity evaluation still passes. Authorization failure in the
  earlier unauthenticated experiment was not evidence about restart recovery.

Reports retain `worldMode`, authorization-check status, original session ID,
event types, and effect count in the owned temporary directory. Keep full local
artifacts private. A failed restart is a useful diagnostic, not passing recovery
evidence or permission to replay an ambiguous external action.

## Next decision and exit boundary

Do not deploy a launch-mode switch based on this experiment. Investigate the
installed world's supported recovery mechanism and runtime startup/lease trace;
evaluate a compatible persistent Workflow world if local-world recovery is not
supported for this deployment. Any new dependency must satisfy Eve's installed
Workflow protocol, use application-owned credentials and existing PostgreSQL
infrastructure where supported, and keep role isolation explicit.

First prove the same-session local checkpoint can recover once, without replaying
its effect. Then run the native Ubuntu/RunWisp drill through Lantern's production
binding, audit and budget path. W02 closes only after those integrated invariants
pass; the next-wave denominator remains eight targets.

## Accepted diagnostic source and validation

Accepted code: `0b6e7e89cf8791f7df4857991331eb3ed9d40ba1`.
Configured OCR completed original coverage and reviewed the auth corrections
cleanly. Refusal classification requires Eve's actual `ClientError` with status
401; an unrelated error carrying that status is not accepted. Development auth
is explicitly selected only when credentials are absent and `EVE_DEV=1`.

The full serialized rerun passed production build, quality (including lint,
typechecks and coverage), 512 PostgreSQL tests, 4,027 main tests, and 23 strict
VCR tests. Main tests retain 92 expected skips; PostgreSQL and VCR have none.
The private report records `acceptance: true`:
`.lantern-dev/validation-suite-1a7c1af0-2870-4568-b85a-f7afc69fc9bc/report.json`.
It links the earlier formatting failure rather than hiding it.

Final-code compiled control and ordinary continuity passed. The final-code
restart still timed out with one effect. This certificate accepts diagnostic
code, not native recovery or live readiness. Delivery remains 1/8 targets closed
and production gates remain 0/6 certified. This documentation-only closeout does
not extend the code certificate to untested runtime changes.
