# W02e — Isolate persistent Workflow storage and recovery by role

This is an opt-in adapter boundary, **not production fleet enablement or W02
closure**. Do not switch active sessions between worlds. The next gate is a
two-role authenticated Eve-host interruption drill, then native Ubuntu/RunWisp
run binding, accounting and side-effect proof.

## Prepare an empty Workflow installation

Use Lantern's common PostgreSQL database. Stop Eve workers, back up state, install
frozen dependencies and build workspace exports before preparation:

```sh
node scripts/prepare-eve-workflow.mjs --role-isolation
```

The command requires explicit `DATABASE_URL`; it does not read `.env` or substitute
`WORKFLOW_POSTGRES_URL`. W02d's pinned pg-boss preservation patch remains required.
Existing unowned Workflow records or unknown row policies cause refusal, not
automatic adoption. Isolation changes are one transaction; upstream bootstrap
has its own migration transaction and may already have completed if isolation
refuses. Inspect ownership rather than deleting legacy state to proceed.

Preparation installs FORCE row-level policies on all nine runtime tables. Runs
have a persistent `lantern_role_key`; child records require a run visible to the
same role. Stream chunks also have role ownership because streams can exist
without a run. A versioned policy manifest detects changes at world creation.
Runtime credentials must not be superuser or BYPASSRLS. Graphile retains its
upstream table-owner worker permission model; do not disable Workflow's policies
to make Graphile start. Grant runtime SELECT only on `lantern_role_isolation`.

## Select the adapter deliberately

Marketing-role definitions support build-time `LANTERN_EVE_PERSISTENT_WORLD=1`
to select `@lantern/eve-world`. Undefined/`0` retains the existing world; other
values refuse. This flag is not enabled by this slice and must not be used for a
production rollout before the remaining drill passes.

`scripts/start-eve-worker` derives `LANTERN_EVE_ROLE` from its server-selected role
argument. The adapter accepts only the eight canonical marketing roles. It uses
normal `DATABASE_URL`, a fixed per-role pool context and job prefix, and refuses
unsafe credentials, mismatched caller pools, or absent/changed policies. A pool
may be reused within one role, never switched between roles. Separate processes
share database/credentials, not a JavaScript pool object.

Eve's installed SDK loads custom worlds through a CommonJS resolver before ESM
import; this package includes a default export condition as well as import/types.
Its asynchronous factory is exercised through that real package-name loader.

## Recover without hiding failure

Upstream startup scans all active runs and catches enqueue errors. The adapter
instead scans its policy-filtered run view, enqueues the original IDs with stable
role/run idempotency keys, and propagates errors. Concurrent start calls share one
promise; failed recovery is not automatically replayed. A newly instantiated
world can reconcile the same durable state. Queue initialization/delivery remain
upstream capabilities, not a new broker. No alternate user turn or uncertain
external mutation is submitted.

Operational events use `@lantern/observability`: world ready, recovered count,
initialization refusal and recovery failure. Errors are sanitized; provider
bodies, stream content and database credentials are never logged by the adapter.
Owned pools close once after world cleanup; caller pools remain caller-owned.

## Scope and compromises

This partitions execution state against accidental cross-role reads, mutations
and restart routing. A PostgreSQL session setting is **not authentication against
an actor with arbitrary SQL access**; runtime adapters are trusted and agents do
not receive database credentials or SQL tools. Canonical application binding,
authorization, approvals, budgets and memory policy remain Lantern's authority.
Role partitioning does not replace those checks or isolate a compromised host.
Privileged maintenance must stop workers first. Do not modify row policies while
existing worlds are running; creation-time attestation is not a continuous monitor.

## Adverse-case evidence

| Case                                             | Required result                           |
| ------------------------------------------------ | ----------------------------------------- |
| Unknown role, bad URL, wrong caller pool         | Refuse before dispatch                    |
| Superuser/BYPASSRLS or changed policy            | Refuse world creation                     |
| Unowned legacy state / unknown policies          | Refuse isolation adoption; preserve state |
| Foreign run read/getMany                         | Not found/null, never foreign data        |
| Foreign child/stream write or owner reassignment | PostgreSQL refusal                        |
| Two roles, new instance of one role              | Recover only its original ID              |
| Concurrent startup / repeated recovery           | Retained logical queue identity           |
| Queue permission fault                           | Rejected startup, not silent success      |
| World shutdown with borrowed pool                | Pool stays usable                         |

The PostgreSQL suite creates runs with the actual SDK, independently reads
ownership and decoded Graphile payloads, exercises streams and negative cases,
and loads the adapter through Eve's real SDK. It does not execute a model,
external action, native service or interrupted HTTP session. Those remain the
next operational acceptance boundary.

[PostgreSQL RLS documentation](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
explains owner/superuser bypass and FORCE policies. Exact integration behavior is
established by the pinned-package tests, not inferred from documentation.

Progress remains delivery wave **1/8 closed (12.5%)** and live gates **0/6 certified**.
