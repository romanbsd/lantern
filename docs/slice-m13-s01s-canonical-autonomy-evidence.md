# M13-S01s — canonical autonomy evidence hydration

## Boundary and operator change

Policy previews and draft simulations accept only canonical evidence UUIDs,
not caller-authored observation timestamps. In Autonomy → draft simulation,
enter references as JSON objects containing `id` only. The server resolves
public evidence belonging to the application in the same repeatable-read
transaction as policy, controls and rolling accounting.

This does not enable new external writes or grant dispatch authority. Presence
and freshness of a source claim do not prove its truth, relevance or business
value. The initial generic policy seam admits only public evidence; internal,
confidential and restricted evidence needs a later explicit authorization policy.

## Implementation and acceptance

1. Define a strict shared evidence snapshot bound to application, capability,
   action, server clock and exact requested reference IDs. Preserve canonical
   observed/expiry timestamps and content digests, never raw content.
2. Batch scoped PostgreSQL reads within the existing context transaction. Verify
   digests; invalid persisted data is an invariant failure. Missing, foreign,
   private, expired, future-observed or future-created references are unavailable, without
   exposing which category they belonged to.
3. Replace submitted descriptors with hydrated references before evaluating
   current/draft policies. Unavailable references and absent required snapshots
   are hard denials; malformed, foreign or overbroad snapshots never authorize.
4. Return safe diagnostics and hydrate the simulation comparison from one shared
   snapshot. The dashboard verifies response scope/clock/IDs and explains the
   canonical/public-only boundary. Simulations remain advisory and read-only.

Test positive fresh public evidence, valid-but-policy-stale evidence, expired,
future, missing/foreign/private references, duplicates and timestamp injection,
snapshot corruption/scope drift, stable response matching, and actual PostgreSQL
preview/simulation consumption. Build workspace packages before testing; keep
source/artifacts stable through full quality, build and configured OCR gates.

Existence is checked in the current read snapshot; creation/observation cutoff
uses canonical domain timestamps. This is not a reconstruction of historical
database commit times or an evidence-relevance judgment.

## Why this slice

S01r completes cost-to-evidence lineage for billed research. Before this slice the
policy core counted caller-authored evidence descriptors in previews; external
action policy/evidence hydration remains explicitly open in the milestone plan.
Canonical hydration supplies that missing seam without treating arbitrary
descriptors as verified records or weakening existing approval/dispatch guards.

## Validation record — 2026-10-07

- Focused contract, reader, service and dashboard tests: 87 passed after review
  remediation, including UUID case normalization and equivalent ISO instants.
- Real PostgreSQL 18/pgvector plus mounted API/signed-Payload integration:
  37 passed across autonomy service, billed-cost attribution and HTTP suites.
  A disposable localhost fixture uses `LANTERN_INTEGRATION_TESTS=1` with a
  guarded `DATABASE_URL`; no production database or provider calls are used.
- `./scripts/quality.sh`: formatting, lint, types, unused-code checks,
  3,557 passed / 89 skipped, 23 additional recorded-provider replay tests,
  shell checks and diff checks passed. Coverage: 87.95% lines, 80.68% branches.
- Public eligible records are tested through the real store/service seam.
  Missing/foreign/wrong-company/private/expired/future-timestamped records
  refuse consistently; corrupt digests raise an invariant error. Preview and
  simulation share canonical metadata and do not persist company events or
  activate the draft. Raw evidence bodies never appear in the result.

- Final `./scripts/build.sh`: packages/server, all eight Eve roles and packaged
  Payload/Next production build passed. Existing Eve bundler trace/debug-name
  warnings remain; this is a Darwin build, not Linux runtime proof.

Initial configured OCR (`6302926..d964ce2`, session
`14f017e9-71e6-453a-88f4-8f6f78aa6530`) completed all six production files with
seven low/medium findings. One invalid `file_read` range was reported; it is
not hidden as a clean tool run. All findings were verified and addressed:
consistent dashboard copy, explicit helper return type, normalized UUIDs at
both contract/store boundaries, order-independent unique reference-set checks,
equivalent-instant clock comparison, and a shared read-options type. Strict
field validation and actual scope/time-change refusals remain intact. Regression
tests cover normalization collisions, direct-store uppercase IDs, reordering,
equivalent timestamps, duplicates and genuine mismatches.

Configured fix-range OCR (`d964ce2..c73f827`, session
`e3b01bb1-b876-4bd0-be81-533dd6d65ed2`) completed all four selected production
files with zero findings and zero failed tool calls. Both manifests have no
failed coverage items. Tests/docs are excluded by OCR defaults and were reviewed
locally. Final post-remediation full quality, PostgreSQL and production-build
results are the counts above.
These checks are local/fixture-backed, not live provider, browser E2E, Linux-VPS
or production proof.

## Following work

Bind another real external action to a deterministic execution profile using
canonical policy/evidence/cost identities. Semantic relevance, sensitivity-aware
authorization and per-action approval-free dispatch remain separate work.
