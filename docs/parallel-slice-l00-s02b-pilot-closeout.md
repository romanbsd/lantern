# L00-S02b — Close the supervised Mycologist pilot

Status: implementation and database replay in progress on `1239e80`; the
signed-in browser drill remains pending. This closes the acceptance gaps
recorded in [the L00-S02 pilot evidence](pilot-evidence/l00-s02-supervised-mycologist-pilot.md),
not G2-S00. It should be a small correction-and-verification slice, not a new
agent or marketing capability.

## Why this slice is next

The merged L00-S02 work exercised Payload login, a $5 Mycologist ceiling,
public Apple market collection, an evidence-linked opportunity and hypothesis,
and credentialed Eve turns with settled spend. The report still marks the
pilot incomplete. Its unresolved items include a missing budget-change audit
in the recorded pilot, an ambiguous `unauthorized` error for mismatched browser
and Payload hosts, overlapping Setup controls, a Learning ranking label that
looks like missing opportunity data, unexercised negative/refusal paths, and a
server image older than the final serializer changes.

Investigate the audit discrepancy before changing code: the current
`ApplicationCommandService.updateBudgetLimit` emits
`application.budget_limit.updated`, while the evidence report mentions a search
for `application.budget_limit.update`. The report's list of all audit event
types also lacks `updated`, so this might be a real missing row, a stale image,
or a different mutation path. Do not assert a cause without replay and a
database-backed test.

## Ownership and boundaries

The implementer owns the pilot closeout report and narrowly related fixes in
`packages/server`, `apps/cms`, and tests; change `packages/db` or Compose only
when a reproduced defect requires it. Update the existing L00-S02 evidence
additively, preserving the original run IDs and failures. Do not rewrite the
historical report to imply the first attempt passed. Preserve the modified
`vendor/mcp-factory` submodule and all unrelated work.

Use the existing PostgreSQL application-command, audit, and operator command
seams. Do not create a direct CMS database write, a second budget-policy path,
or a new audit table. Keep Mycologist's mutation controls off except for a
specific, supervised test that is immediately reverted.

## Implementation and verification

1. On the exact merged checkout, rebuild **server, worker, CMS, and RunWisp**
   from the same commit into a disposable Compose project. Record commit,
   image digests, migration state, and database provenance. Do not delete or
   reset existing pilot volumes. Recheck `./scripts/quality.sh` and the
   production build before the drill.
2. Repeat one budget-ceiling update through the signed-in Payload command
   relay. Compare the response, `applications`, `budget_limits`, and
   `audit_events` in the same application. Search the actual
   `application.budget_limit.updated` event type. If the audit is missing,
   trace the command route and fix the authoritative service path; add a
   real-PostgreSQL regression test showing one persisted change and one scoped
   audit row, including retry behavior. If present, correct the report's
   diagnosis with the exact query and image evidence.
3. Reproduce the host-mismatch authentication failure without exposing a
   secret. Make the operator-facing error distinguish a session/host-origin
   mismatch from an authorization denial, while keeping responses generic
   enough not to disclose tokens or internal URLs. Add a focused UI/route test.
4. Fix Setup control overlap and exercise the forms by keyboard and pointer
   at the supported desktop viewport. Make Learning distinguish a newly
   recorded opportunity from a separately generated ranking snapshot; do not
   fabricate a ranking or hide the stored opportunity. Add focused component
   tests for both cases.
5. Complete the remaining L00-S02 negative checks: exhausted or unpriced
   model budget refuses before provider dispatch; a cross-application evidence
   citation is rejected; disabled publishing/external actions cannot execute;
   failed or cancelled runs stay visible. Prefer bounded service-level tests
   and one safe operator-path demonstration over deliberately spending money
   to exhaust a live ceiling. Do not send a live publication proposal solely
   to satisfy a test.
6. Repeat the signed-in Learning form click-through using the rebuilt CMS.
   Verify persisted opportunity, hypothesis, and explicit decision in
   PostgreSQL and the operator view. Scan sanitized logs for identifiers and
   errors without credentials, raw provider payloads, or sensitive content.

Run focused tests after each fix, relevant PostgreSQL suites, the full
`./scripts/quality.sh`, production build, and `ocr review` with configured
defaults after the code diff. Address actionable findings. Obtain required
authorization before sending private source to an external review provider.

## Exit criteria

- The L00-S02 report has an additive closeout section with each formerly open
  item marked passed, still failing, or not attempted, supported by exact
  commit/image/record evidence.
- Budget changes are scoped and auditable, or the original audit finding is
  corrected with independently checked evidence; no missing event is waved
  away because the code appears to call an audit function.
- An operator can complete the authenticated Setup and Learning path without
  a misleading data-loss or authorization impression.
- Negative controls are proven by tests and the bounded drill without
  increasing autonomous authority or external spend.
- Only when all L00-S02 acceptance criteria pass is the pilot called complete.
  G2 remains open for mid-turn/clean-VPS recovery, live approved Payload
  publish/compensation, and a live GA4 or Search Console ledger write.
