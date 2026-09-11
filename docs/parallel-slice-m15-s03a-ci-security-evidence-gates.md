# Parallel implementation plan: M15-S03a CI and security evidence gates

Status: implemented and reconciled on the integration branch. The result is advisory until repository/CI identity binding exists.

Reconciliation makes parser truncation `unsupported`, recomputes finding fingerprints from canonical fields, validates severity totals, rejects unverifiable version schemes, namespaces evidence idempotency, retains bounded canonical report/policy preimages, and disallows unhydrated artifact-evidence references. Oversized evidence fails closed at the evidence-store boundary.

Implement bounded CI/security report normalization, deterministic delivery-gate evaluation, and immutable application-scoped evidence without granting repository, pull-request, deployment, or code-execution authority.

> **Parallel-work boundary:** this is the read-only evidence and policy foundation of M15-S03, not the complete engineering milestone. It can be built before repository adapters and sandboxed coding agents because a CI job submits already-produced reports. At dispatch, branch from the latest clean integration commit and record it in the handoff; `d018553` is the planning baseline.

## Deliver the CI outcome

A CI pipeline can normalize bounded test, coverage, SARIF, and OSV results, submit the normalized report for exactly one Lantern application and commit, and receive a deterministic `passed`, `failed`, or `inconclusive` delivery-gate decision. Lantern stores the source report digest, policy version, complete issue codes, and immutable decision evidence.

The result is advisory evidence until later repository/release slices consume it. This slice does not post a GitHub status, merge a pull request, execute tests, refresh a baseline automatically, or deploy anything.

```mermaid
flowchart LR
    CI[Existing CI job] --> N[Bounded local normalizer]
    S[SARIF] --> N
    O[OSV JSON] --> N
    T[Test and coverage summaries] --> N
    N --> API[Application-scoped Lantern endpoint]
    API --> P[Deterministic gate policy]
    B[(Optional baseline evidence)] --> P
    P --> E[(Immutable evaluation evidence)]
    E --> D[passed / failed / inconclusive]
```

## Reuse the canonical evidence path

| Existing seam                                     | How this slice uses it                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `packages/db/src/evidence-store.ts`               | Record source-normalization and gate-decision evidence; hydrate a baseline only through application-scoped evidence APIs. |
| `packages/core/src/evidence.ts`                   | Reuse canonical evidence references and URL allowlisting.                                                                 |
| `packages/server/src/operator-command-service.ts` | Validate application, policy, evidence references, idempotency, and persistence once.                                     |
| `packages/contracts/src/integrations.ts`          | A future CI connection may be referenced, but this slice needs no provider credential or health check.                    |
| `packages/db/src/release-artifact-store.ts`       | Reuse commit/checksum vocabulary; do not mark a release artifact verified or submission-ready here.                       |
| `packages/observability`                          | Log structured gate metadata and issue codes without source code, findings text, secrets, or report bodies.               |

No schema migration is expected. Use immutable evidence as the authoritative record. If an implementation requires mutable gate state or a repository table, stop and defer it to M15-S01/M15-S04 rather than adding a competing engineering control plane.

## Own the delivery-gate surface

The implementing agent owns these areas and focused tests:

| Path                                              | Intended change                                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/delivery-gates.ts`        | Add strict normalized-report, policy, finding, baseline, and decision schemas.                          |
| `packages/adapters/src/delivery-gate-reports.ts`  | Add pure bounded parsers for SARIF 2.1.0, OSV-Scanner JSON, coverage summary, and generic test summary. |
| `packages/core/src/delivery-gates.ts`             | Add deterministic fingerprints, baseline comparison, and gate evaluator.                                |
| `packages/server/src/routes/delivery-gates.ts`    | Add an application-scoped normalized-report submission/read endpoint.                                   |
| `packages/server/src/operator-command-service.ts` | Add one command that hydrates authorized baseline evidence, evaluates, and records evidence.            |
| `packages/server/src/app.ts`                      | Wire the route.                                                                                         |
| `scripts/submit-delivery-gate.mjs`                | Add a CI-friendly utility that normalizes local files and submits one bounded report.                   |
| Corresponding tests and sanitized fixtures        | Prove parsers, policy, route, PostgreSQL persistence, isolation, and CLI behavior.                      |

Do not modify `packages/agent-runtime`, `packages/publishing`, `packages/memory`, `packages/mnemon`, `apps/cms`, database migrations/schema, Docker/systemd files, or `pnpm-lock.yaml`. Use existing Zod, crypto, fetch, logging, and CLI conventions; no new dependency is expected.

## Normalize a small stable report contract

Create `DeliveryGateReportSchema` with:

| Field             | Invariant                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| `requestId`       | UUID idempotency key retained across retries.                                                         |
| `repository`      | Credential-free HTTPS repository URL plus repository-relative project path when needed.               |
| `commitSha`       | Full lowercase Git SHA-1 or SHA-256; never a branch name substitute.                                  |
| `ref`             | Bounded non-secret ref recorded as provenance only.                                                   |
| `ci`              | Provider slug, run ID, credential-free run URL, workflow name, attempt, started/completed timestamps. |
| `producer`        | Kind and stable actor/run identifier that produced the change.                                        |
| `reviewer`        | Nullable independent reviewer/check-run identity; equality with producer is policy-visible.           |
| `sources`         | Bounded normalized test, coverage, static-analysis, dependency, mobile, and build summaries.          |
| `sourceArtifacts` | Format, tool/version, SHA-256, byte size, optional application-owned artifact/evidence reference.     |
| `completedAt`     | Required gate observation time used for freshness.                                                    |

Source kinds and minimum normalized data:

- `tests`: passed, failed, skipped, errored, duration, suite count;
- `coverage`: line/branch/function/statement covered and total counts, with percentages derived in Lantern;
- `static_analysis`: SARIF tool/rule fingerprints and severity counts;
- `dependencies`: OSV package/ecosystem/version/advisory fingerprints and severity or explicit unknown severity;
- `mobile`: platform, test kind, passed/failed/skipped/errored counts;
- `build`: artifact identity, checksum, and success/failure/error status.

Use status values `passed`, `failed`, `error`, `cancelled`, `skipped`, `not_run`, and `unsupported`. Never translate `error`, `cancelled`, missing, empty, unsupported, or stale into a pass or healthy zero.

Report bodies, source snippets, stack traces, environment dumps, dependency lockfiles, and arbitrary CI logs do not belong in the normalized contract. Preserve their digest and a credential-free artifact/evidence reference when needed.

## Parse untrusted reports locally and defensively

The submission utility reads explicitly named files and uses pure parsers from `packages/adapters`. It must:

- reject files above a documented byte limit before parsing;
- accept only SARIF 2.1.0 and the pinned reviewed OSV-Scanner JSON shape;
- cap runs, tools, results, rules, packages, advisories, and string lengths;
- ignore unknown properties but record an `unsupported_shape` warning when required semantics are missing;
- normalize paths to repository-relative forward-slash form and reject traversal/absolute paths;
- never emit source snippets, fixes, stack traces, environment variables, tokens, or raw properties;
- calculate the SHA-256 over exact input bytes before parsing;
- sort tools, checks, and finding fingerprints deterministically;
- return `no_data`/`unsupported` rather than an empty successful report.

Finding fingerprints are deterministic from normalized tool, rule/advisory ID, repository-relative path or package identity, and a bounded stable location/package version. Do not fingerprint free-form messages, line snippets, timestamps, or ordering.

The CLI accepts explicit paths and the Lantern base URL/application ID through arguments or established environment variables. Authentication uses the existing Lantern API mechanism. It prints the decision summary and evidence ID, not report content or credentials. `--dry-run` performs local normalization/evaluation preview and makes no HTTP request.

## Evaluate a versioned policy deterministically

Define `DeliveryGatePolicySchema` with:

- stable `policyKey` and positive revision;
- maximum report age;
- required source kinds;
- required independent-review flag;
- minimum test count and zero allowed required-test failures/errors;
- minimum line and branch coverage expressed as exact basis points;
- maximum new findings by severity;
- severities that always block;
- rules for skipped/cancelled/error/unsupported sources;
- optional baseline evidence ID and exact baseline content digest;
- allowed tool names and minimum reviewed tool versions where policy requires them.

Expose:

```typescript
function evaluateDeliveryGate(
  report: DeliveryGateReport,
  policy: DeliveryGatePolicy,
  baseline: DeliveryGateBaseline | null,
  evaluatedAt: string,
): DeliveryGateDecision;
```

The decision contains stable ordered issues, observed source coverage, new/resolved/unchanged finding counts, derived coverage basis points, source and policy digests, baseline evidence/digest when used, and one status:

- `failed`: a required check failed, a blocking new finding exists, exact commit/provenance conflicts, or a threshold is definitively violated;
- `inconclusive`: required data is missing, stale, malformed, error/cancelled/skipped/unsupported, empty when data was expected, or baseline/tool semantics are insufficient;
- `passed`: every required source is fresh and complete, all deterministic thresholds pass, and independent review requirements are satisfied.

`passed` is impossible when a required source is `no_data`. LLM output is never a required check substitute and can never override a deterministic failure or inconclusive result.

Baselines are immutable prior evidence records in the same application. Require the exact evidence ID and content digest. Missing, cross-application, superseded, or digest-mismatched baselines make the result inconclusive. Never create or refresh a baseline as a side effect of evaluation.

## Record evidence and preserve idempotency

Add:

```text
POST /api/applications/:applicationId/delivery-gate-evaluations
GET  /api/applications/:applicationId/delivery-gate-evaluations/:evidenceId
```

The POST route accepts only the normalized report and policy, not raw SARIF/OSV. The command service:

1. requires the application;
2. parses the strict report and policy;
3. hydrates the optional baseline through application-scoped evidence lookup;
4. evaluates with an injected clock;
5. constructs strict evidence content version `1.0.0`;
6. calculates canonical digests in Lantern;
7. records source `engineering:delivery_gate` with provenance and trace identifiers;
8. returns decision and evidence ID.

Application ID plus request ID is the idempotency identity. An equivalent retry returns the original logical result. Reusing it with a different report, policy, commit, or baseline conflicts. Add the narrowest atomic evidence-store support necessary if the current API cannot enforce this without a race; do not add a new table solely as an idempotency cache.

The GET route hydrates only an application-authorized evidence record whose schema/source match this feature. It must not become a generic evidence bypass.

## Handle failures explicitly

| Condition                                | Required behavior                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| Missing/empty required report            | `inconclusive`, never pass.                                                     |
| Test/static-analysis tool crashed        | `inconclusive` unless a separate definitive failure exists.                     |
| Seeded required test or blocking finding | `failed`.                                                                       |
| Stale report or mismatched commit        | `inconclusive` or `failed` according to explicit policy; never silently accept. |
| Baseline missing/digest mismatch         | `inconclusive`; do not refresh it.                                              |
| Cross-application evidence/artifact      | Scoped not found; persist nothing.                                              |
| Equivalent retry                         | Return original evidence-backed decision.                                       |
| Conflicting retry                        | Conflict; preserve original.                                                    |
| Database failure                         | Return failure and no partial evidence/event state.                             |

Logs include application, repository host/path hash, commit, CI provider/run ID, request ID, policy key/revision, source kinds/statuses, issue codes, decision, evidence ID, and durations. Never log findings text, source paths when policy marks them sensitive, source snippets, raw reports, environment variables, credentials, or complete query-bearing URLs.

## Prove the behavior

Required tests:

1. Golden sanitized SARIF and OSV fixtures normalize identically regardless of input ordering.
2. Oversized files, traversal paths, unsupported versions, excessive results, and secret-bearing arbitrary properties are rejected or safely omitted.
3. Empty SARIF/OSV with a producer error is `inconclusive`, not a clean zero.
4. Seeded critical/high findings and failing required tests produce `failed`.
5. Missing, cancelled, skipped, stale, and errored required sources cannot pass.
6. Coverage uses exact covered/total counts and basis points; rounding cannot cross a threshold incorrectly.
7. A valid baseline classifies new/resolved/unchanged findings reproducibly; changing its digest makes evaluation inconclusive.
8. Producer/reviewer equality blocks a policy requiring independent review.
9. Spore, Mycologist, and a generated third application cannot hydrate one another's baseline, artifact, or gate evidence.
10. Equivalent request retry creates one logical evidence result; changed commit/report/policy under the same request ID conflicts.
11. Real PostgreSQL route tests assert evidence content, provenance, company-event side effect, scoped read, and rollback.
12. Log capture contains no source snippet, report body, environment value, token, or unbounded finding text.
13. CLI dry run makes no network request; submit mode sends the exact normalized digest and handles non-success responses without swallowing errors.
14. The gate result alone does not update release readiness, GitHub status, PR state, or deployment state.

## Verify before handoff

Run:

```bash
./node_modules/.bin/vitest run \
  packages/contracts/test/delivery-gates.test.ts \
  packages/adapters/test/delivery-gate-reports.test.ts \
  packages/core/test/delivery-gates.test.ts \
  packages/server/test/delivery-gate-routes.test.ts \
  scripts/test/submit-delivery-gate.test.ts
./scripts/postgres-verify.sh
./scripts/typecheck.sh
./scripts/quality.sh
git diff --check
```

Keep fixtures sanitized and offline. Run PostgreSQL extension/bootstrap suites serially. Do not lower coverage thresholds or update snapshots/baselines merely to make tests green.

## Keep these items out of scope

- GitHub/GitLab repository binding, issue/PR/status writes, checks API, or OAuth.
- Running CI, tests, scanners, builds, mobile emulators, or arbitrary commands inside Lantern.
- Coding-agent worktrees, E2B/Daytona, code review prompts, or LLM security approval.
- Release-artifact verification, store submission, deployment, rollout, or rollback.
- Automatic baseline creation or suppression of existing/new findings.
- Full raw report/log storage in PostgreSQL, prompts, logs, evidence content, or Mnemon.
- Payload UI.

## Meet the definition of done

- A CI pipeline can produce and submit a bounded normalized gate report for one application and exact commit.
- Deterministic code distinguishes pass, failure, and inconclusive data with explicit issue codes.
- Immutable evidence preserves policy, report, baseline, provenance, and decision digests.
- Seeded defects fail, infrastructure/tool failures remain inconclusive, and LLM output cannot override either.
- Application isolation, baseline authorization, idempotency, hostile report handling, and PostgreSQL state are behavior-tested.
- No repository, code-execution, PR, release, or deployment authority is introduced.
- Focused and full verification passes.
- The handoff reports base commit, changed files, fixtures, commands/results, claim level, deferred findings, and commit hash.

Use commit message:

```text
feat(engineering): add deterministic delivery gate evidence
```
