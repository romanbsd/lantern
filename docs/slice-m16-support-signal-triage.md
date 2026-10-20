# Review support-product proposals in Payload

## Outcome and scope

Application operators can inspect extracted support-product proposals and
explicitly validate or reject one using its current version and a reason.
Validation is human judgment, not automated verification of a support claim.
This slice grants no provider, deployment, publication or automatic-validation
authority and does not close the release-attributed learning outcome.

Use the existing React/Next/Payload workspace, canonical signal schemas, bounded
PostgresSupportProductSignalStore read, and authenticated Payload command relay.
No new dependency, state authority, API framework, database schema, queue, or
pagination framework is needed. Existing listSignals is capped at 200 records,
newest first: the UI must state that bound rather than claim complete history.

## Implementation

- Add `/applications/[applicationId]/support-signals` and a Support signals tab.
  Follow existing workspace page authentication and application-not-found rules.
  Authenticate before data reads; validate explicit application scope. Verify
  existence through the existing dashboard store before loading signals.
- Add a small support-store accessor using the existing CMS database pool.
  Use existing listSignals(applicationId), including its canonical privacy-safe
  projection; do not query raw evidence or duplicate its policy in CMS.
- Add one focused client component using existing Card/StatusPill/form patterns.
  Show statement only when policy-authorized, kind, state, version, extractor
  identity, occurrence window and evidence identifiers/count, never raw messages.
  Show a bounded-read notice and useful empty/policy-blocked states.
- Only proposed, same-application, unblocked records with a non-null statement
  offer validation/rejection. Other states are read-only. Defensively suppress
  content and commands for a foreign-scope or blocked record even if poisoned
  props contain a statement. Do not bypass the backend's authoritative policy.
- Submit `support_product_signal.disposition` via submitLanternCommand. The
  canonical input is requestId, expectedVersion, status(validated|rejected) and
  reason; command scope is applicationId plus signalId. Never supply actor:
  the relay derives `payload-user:<id>` from authenticated Payload request.user.
- Validate input with the canonical disposition schema. Capture immutable intent
  at submission. Generate requestId and transport idempotency identity once per
  logical operation, retain them for ambiguous retries of the same intent, and
  generate new identity only for changed intent/version or completed operation.
  Ref/in-flight guards prevent two same-tick duplicate submissions; disable form
  controls while pending. Do not automatically replay after uncertainty.
- Refresh on success. Surface safe backend refusal/stale-version feedback and
  require operator re-review after a version conflict, never silently reapply to
  a newer version. Never show success on a failed/malformed response.

## Owned paths

- `apps/cms/src/lantern-dashboard-store.ts`
- `apps/cms/src/components/ApplicationWorkspaceHeader.tsx`
- `apps/cms/src/components/OperatorSupportSignals.tsx`
- `apps/cms/src/app/(operator)/applications/[applicationId]/support-signals/page.tsx`
- `apps/cms/test/operator-support-signals.interaction.test.tsx`
- `apps/cms/test/support-signals-page.test.tsx`
- `packages/server/test/support-product-signal-service.integration.test.ts`
- This specification.

No production DB/server/contracts changes are planned. Stop and return concrete
evidence to Sol if those seams cannot support this outcome; do not expand scope.

### Required development gate correction

The existing task manifest rejects literal bracket characters in Next route
paths. Sol owns the bounded correction in `scripts/development-task.mjs` and
`scripts/test/development-task.test.ts`: allow literal bracketed source names
while preserving exact ownership, traversal/secret/symlink and wildcard refusal.
Regression tests must show a declared bracketed route cannot claim a lookalike
path. This prerequisite was added before its edits; high-risk full validation
now applies to the combined slice. No broader workflow redesign is authorized.

Full acceptance also exposed a shared acknowledgement-fixture collision: its
default inbox ID retained only12random bits even though active account/inbox
bindings are unique across applications. Sol owns a narrow fixture correction
and deterministic entropy/safe-integer regression in
`packages/db/test/support-acknowledgement-fixture.ts` and its `.test.ts` sibling.
Keep the failed acceptance report and old-range review immutable; re-review the
new committed range and rerun full acceptance, without relaxing product policy.

### Framework-neutral relay test boundary

Full canonical lint revealed that importing the Payload-typed endpoint into the
backend integration project also imports Next's global `ProcessEnv` augmentation.
It incorrectly makes `NODE_ENV` required across unrelated backend subprocesses.
Move the existing command handler and upstream parser unchanged into
`apps/cms/src/lantern-command-relay.ts`, using a minimal structural request type.
The existing endpoint imports/re-exports and consumes that same handler; its
Payload `Endpoint` typing remains at the framework boundary. The PostgreSQL test
imports the production-consumed neutral handler, not a mock or copied relay.
Preserve all origin, authenticated actor, idempotency, timeout and response rules.
No backend environment values, lint suppressions or ambient types are changed.
The exact manifest expands to eight production files and 900 changed lines to
include this narrow acceptance repair before its implementation.

## Adverse cases and evidence

Component/page tests exercise production components and page auth/read wiring:
bounded/empty view, explicit app scope, privacy-poisoned content suppression,
non-proposed read-only state, real form input/schema validation, exact command
and immutable request identity, double-click/in-flight refusal, same-intent
ambiguous retry, changed-intent fresh identity, error/stale feedback and refresh.

Extend the existing server PostgreSQL fixture with actual createApp internal
Payload-command routing plus real SupportProductSignalService/stores. Compose
the actual CMS createPayloadCommandEndpoint using a test transport to that real
Express route (no fake domain service), or equivalent production relay coverage.
Assert persisted validated/rejected status/version, signal event and truthful
human audit actor. Prove unauthenticated/foreign-scope/invalidated/stale-version
refusals preserve status/event counts with otherwise-valid fixtures and a
positive control. Do not claim a mocked button call proves persisted behavior.
Use existing fixture setup, normalizer and isolation recipes; no new harness.

Use DATABASE_URL with LANTERN_INTEGRATION_TESTS=1, never TEST_DATABASE_URL.
Serialize PostgreSQL suites and retain the existing manual regressions. Rebuild
changed workspace exports before tests that import dist. Scoped formatting,
lint/type/export and focused tests precede committed independent Luna review.
Routine batch cadence applies unless risk detection requires full acceptance;
focused evidence remains acceptance:false, not a production/full-batch claim.

Browser/session/live deployment proof is separate from these local composition
tests. Source proposals still require human review and a later release-linked
prediction/measurement/outcome chain.
