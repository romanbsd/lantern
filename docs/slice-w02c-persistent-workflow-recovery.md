# Prove persistent Eve recovery before native rollout

This is an authenticated local-process proof, **not** the native RunWisp,
Lantern binding, billed-tool, budget, audit or live-production certificate.
W02 remains open until that integrated proof passes. Do not replay an uncertain
external action or unlock queue rows to make this drill pass.

## Run the persistent-world pair

```sh
# Use only an explicitly disposable database with a standalone test name segment.
export DATABASE_URL=postgres://lantern:lantern-fixture@127.0.0.1:55443/lantern_test
node scripts/eve-restart-drill.mjs --control --postgres-world
node scripts/eve-restart-drill.mjs --postgres-world
```

The existing database guard rejects missing, malformed, non-PostgreSQL and
non-test URLs before creating the fixture or starting a host. This mode bootstraps
the official world's tables and Graphile queue only after refusing an existing
`pgboss` schema or `workflow._pgboss_pending_jobs` staging table. Upstream 5.0.3
otherwise migrates and drops legacy pg-boss state; that must never consume
Lantern's authoritative queue. The guard runs before fixture creation or bootstrap.
Never aim it at an application deployment or share its queue
with a live fleet. Build and runtime environment allowlists remain separate;
credentials are runtime-only. No provider key is inherited.

Each drill uses a new application ID and queue job prefix, fixed across its own
restart. Basic-auth refusal probes run before the original turn and after host
replacement. Workflow delivery stays on the owned IPv4 listener. Success requires
the same session's exact output, a completed-turn boundary, one independently
counted checkpoint effect, and the matching run ID read from PostgreSQL.
An open multi-turn session may have PostgreSQL status `running` after the turn
has completed and emitted `session.waiting`.

## Fix and shutdown boundaries

The installed Eve 0.77.0 sandbox shutdown handler previously exited after sandbox
cleanup without awaiting the Workflow world. With the PostgreSQL world, interrupted
and graceful fixture stops left active queue leases; changing the HTTP launch
wrapper alone did not establish recovery.

`patches/eve@0.77.0.patch` makes the existing bounded handler await the asynchronous
world accessor and `world.close()` as well as sandbox cleanup. Concurrent signal
and close hooks share one cleanup promise, preventing double pool closure. Closure failures
are logged by resource type and error name without exposing credential-bearing
messages. The existing 15-second cleanup bound remains; a hung world is not
silently treated as a clean drain. Revisit and remove the exact-version patch
when upstream provides equivalent behavior, using the default-accessor regression
and restart drill as removal gates.

The persistent drill permits 15 seconds for process termination and uses a
10-second server connection-close window, exceeding Graphile's five-second
delivery-abort window. It reports `stopGraceMilliseconds`, `serverShutdownSeconds`
and `restartStopOutcome` so this graceful proof cannot be confused with W02a's
two-second interrupted-stop test. A forced kill is not a graceful-drain result.
No locks are manually released and no new user turn is submitted.

The fixture pins the current official PostgreSQL world at `5.0.3`; it is selected
by Eve's runtime package-name loader, which is why Knip has an exact fixture-only
dependency exception. Optional `cbor-extract` native install scripts are disabled;
the exercised JavaScript encoding path works without them. Runtime packages
remain on Eve 0.77.0 with the pinned patch; production world selection is unchanged.

## Adverse cases and next acceptance

Regression tests cover unsafe database refusal, real PostgreSQL preservation of
both legacy queue and staging data, pending asynchronous world closure,
the real default world accessor, logged closure faults without secret messages,
and a bounded hung-world timeout. Existing checks still refuse missing/incorrect
auth, foreign scope, repeated effects, wrong output and incomplete turns.

The patched PostgreSQL fixture has completed the same original session after
restart with one effect and a matching persistent run ID. Paired controls are
separate evidence; neither this local proof nor code acceptance closes W02.

Next, introduce an explicit production-world configuration and migration seam,
with role-safe queue routing and recovery scans (not just a job prefix), common PostgreSQL credentials, reviewed migrations
that cannot migrate/drop Lantern's pg-boss schema, graceful resource
ordering, protected callback routes and integrated logging. Then exercise the
native Ubuntu/RunWisp restart through Lantern's actual run binding and accounting,
including completed provider output, cancellation and ambiguous external effects.
Do not change deployed world or Eve versions while active sessions are undrained.

Sources: [official PostgreSQL-world configuration and security guidance](https://github.com/vercel/workflow/tree/main/packages/world-postgres),
and the installed Eve 0.77.0 shutdown implementation. External documentation is
design context; the fixture tests establish this pinned combination's behavior.

## Accepted code and evidence

Accepted source: `0bf5261893684eb82cffa2b8d0694903312f6f60`. Configured OCR
completed selected coverage and reviewed all correction ranges; its final
correction is clean. The unsupported dependency patch, tests and docs were
inspected locally. No provider/model override was used.

The final serialized report records `acceptance: true`:
`.lantern-dev/validation-suite-ebf6c749-28d7-4f30-b3df-d1bb533b9dd7/report.json`.
Build and quality passed; PostgreSQL passed 514 tests across 73 files with no
skips; main tests passed 4,039 with 94 expected skips; strict VCR passed 23 with
no skips. The report links the earlier complete run and records the migration
safety correction as the rerun reason.

Repeated pinned-host restart/control runs completed with one effect and the
original run ID in PostgreSQL. Real refusal tests preserved seeded legacy queue
and staging rows. Production world configuration remains unchanged. This
documentation-only closeout does not extend the source certificate to future
runtime changes. W02 is still open: delivery-wave closure remains 1/8 and live
release gates remain 0/6 certified.
