# M13-S01v — Mastodon admission diagnostics and history

Historical admission is not proof of provider execution, successful publication,
or permission to retry. This slice is read-only; it does not change approvals,
policy, publishing, accounting or reconciliation.

## Inspect a post's admission decisions

Open **Applications → your application → Autonomy → View Mastodon admission
history and refusal diagnostics**. Filter by allowed/refused decision and an
optional canonical Mastodon action UUID. The page shows up to 25 records by
default; the query limit can be 1–100. **Older admission decisions** preserves the
filters and limit. Submitting the filter form resets the cursor.

Each card distinguishes:

- The immutable decision: time, reasons, policy revision/digest, guard outcomes,
  exact request/export digests, historical lease/attempt/dispatch sequence and
  canonical evidence metadata.
- Current action metadata from the read snapshot: status, attempt count,
  completion timestamp, response presence and provider-reference presence.
  Presence alone does not establish provider success.

There is no dispatch, retry, replay, approval, cancellation or recovery action on
this page. An old allowed receipt on a reconciling action must not be replayed.
An empty result means no matching recorded admission, not no provider activity:
preflight failures can precede the admission boundary.

## Read through the operator API

`GET /api/applications/:applicationId/external-action-admissions` uses the existing
trusted-origin/operator middleware and returns `Cache-Control: no-store`.
Only the reviewed `mastodon_public_text_v1` profile is implemented here despite
the provider-neutral route name.

| Query      | Meaning                                                    | Bound                     |
| ---------- | ---------------------------------------------------------- | ------------------------- |
| `limit`    | Maximum displayed receipts                                 | Integer 1–100, default 25 |
| `decision` | Historical decision                                        | `allowed` or `refused`    |
| `actionId` | Canonical Mastodon action in this application              | UUID                      |
| `cursor`   | Last displayed admission ID from the same filtered history | UUID                      |

Unknown fields, arrays, invalid UUIDs and invalid bounds return 400. Missing
application, foreign/unknown action, or cursor outside the exact application and
filters returns the same generic 404. Unexpected storage failures and invalid
stored/injected responses fail as 500, never as empty history or caller-invalid 400. No mutation methods are registered.

The response contains `applicationId`, `readCompletedAt`, `items`, `nextCursor`
and literal `dispatchPermissionGranted: false`. Each item has `admission` and
`currentAction`. Canonical contracts are strict and bind item identity, application,
company and request digest. Transport validation additionally binds response
scope, filter, page size and cursor exclusion; duplicate receipts are rejected.

## Persistence and seams

`PostgresExternalActionAdmissionReadStore.list` uses the existing PostgreSQL pool
and a repeatable-read, read-only transaction. Both the API and Payload use this
seam. No provider calls, new workers, pools, tables or migration are introduced.

The query orders `(evaluated_at DESC, id DESC)` and resolves the cursor timestamp
inside PostgreSQL. Sub-millisecond precision is never rounded through a
JavaScript Date for pagination. The original receipt timestamp remains in its
JSON record; SQL headers and canonical action/company identity are validated
before returning it. Corruption fails closed.

The current response and provider reference are projected only as booleans;
their values never leave PostgreSQL. Requests, post copy, account identities,
credentials, provider bodies and errors are not selected into the diagnostics.
Evidence includes only canonical public reference metadata already recorded by
admission, not evidence content or a newly authorized recall.

This is a snapshot, not a complete transition history, fresh readiness check or
instantaneous cross-service cutoff. Current policy/control inspection remains a
separate operation. Other external-action profiles remain future work.

## Validation and remaining work

Focused contracts, authenticated route tests and rendered Payload tests exercise
scope/filter binding, hidden-field refusal, query validation, empty states,
historical-vs-current copy, pagination and absence of replay controls. Serialized
PostgreSQL publisher tests exercise production receipt creation, mounted API,
exact timestamp keysets, foreign/filtered cursors, immutable history, safe current
metadata, and privileged disposable-fixture corruption refusal.

Validation (2026-10-07):

- 23 focused contract/API/rendered-dashboard tests passed.
- 92 serialized PostgreSQL publisher/history and mounted API regressions passed.
  The fixture timestamp inserts explicitly use text-to-timestamptz conversion to
  preserve microseconds; this independently exercises the exact keyset boundary.
- Changed contracts/database/server builds, targeted ESLint and workspace type
  checking passed.
- `./scripts/quality.sh` passed: 3,638 tests (90 skipped), 23 strict recorded-provider
  replay tests, formatting, lint, types, unused-code, shell and diff checks.
  Coverage: 87.85% lines, 80.66% branches and 85.16% functions.
- Production `./scripts/build.sh` passed for workspace packages, server, all eight
  Eve roles and Payload. Existing bundler debug-name notices remain.
- Configured OCR on `4a4e1b8..36feedd` (session
  `4c8806e7-f9ae-4183-9c2a-f0fde371535d`) completed all 12 selected files with
  zero lookup-tool failures and one low finding. The guard-label map now uses
  `satisfies Record<keyof ExternalActionAdmission["guards"], string>` so contract
  drift fails compilation. CMS type checking and 16 focused contract/UI tests
  passed after this type-only fix. Full quality and build results above precede
  the fix; no runtime behavior changed.
- Follow-up configured OCR on `cd94ae4` (session
  `988b4df4-bfdf-4686-adeb-fae284fecd61`) completed its one selected file with
  no findings and no lookup-tool failures. The first attempt did not start due
  to an automatic approval-review timeout; the permitted single retry completed.
  Provider/model settings were unchanged throughout. Test/docs inspection was
  local because OCR excludes them by default.
- The owned disposable PostgreSQL fixture and temporary volumes were removed
  after validation; other containers and application data were untouched.

Fixture-backed tests and production builds are not live Mastodon, browser
end-to-end, Linux VPS or production proof. No live publishing was performed.

Next: bounded refusal triage that can distinguish preflight failures (which may
have no admission receipt) from admission denials and ambiguous provider outcomes,
without introducing replay authority or treating receipt counts as outcomes.
