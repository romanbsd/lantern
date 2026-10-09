# Reconcile development validation with current master

D06 integrates D04's serialized validation runner and fixture corrections plus
D05's resumable OCR diagnostics onto master `0718045`. Earlier worktree results
do not certify the integrated source or newer dependency versions.

## Scope and non-goals

Keep master's upgraded manifests, lockfile, dependency compatibility fixes, and
Supertest patch. Add only the root PostgreSQL client dependency required by the
validator. Preserve the original D04/D05 branches and private failed reports.
No production behavior, deployment, provider/model selection, OCR timeout,
coverage threshold, or approval policy changes are part of this slice.

## Adverse cases and required evidence

| Risk                                                                  | Check                                                                                                                                               |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Integration downgrades a dependency or loses a master's fix           | Compare manifests and tracked changes against the fixed master base; frozen-lockfile install                                                        |
| Review misses the previously timed-out validator                      | Complete review of the entire integrated range, correct verified findings, and complete clean correction review; no failed items, tools, or waivers |
| Null-comment timeout is incorrectly accepted                          | Workflow regression tests and retained failed review diagnostics; ordinary unchanged-input resume                                                   |
| SQL fixtures only pass under bypassed tenant isolation                | Mnemon uses a non-superuser, non-BYPASSRLS role; production freshness and authorization stay unchanged                                              |
| Bootstrap races or stale dist create misleading test outcomes         | Run the validator's build → serialized PostgreSQL → quality sequence without source edits                                                           |
| Missing or skipped SQL suites look green                              | Compare reported file count with the discovered inventory and reject required skipped cases                                                         |
| A different range, changing source, or partial gates grant acceptance | Current raw OCR and wrapper evidence must match the range and fingerprint; all three gates required                                                 |

## Execute the final acceptance pass

When reconciling dependency updates, run workspace-wide lint before committing
and reviewing the stable snapshot. Frozen installation alone does not prove type
compatibility. Nock 15 exposes `Definition` through its merged default namespace;
the VCR helpers use `nock.Definition`, without changing sanitized recordings or
runtime behavior. Scoped lint and all 23 strict replay cases exercise this seam.

```sh
pnpm exec eslint .
```

Lock cleanup must also preserve the primary error/stale outcome and record its
own failure separately; passed/failed/stale regression cases enforce this.

Commit the integration and finish OCR first:

```sh
./scripts/review-slice.sh --from 0718045
```

Inspect findings against source, batch corrections, and review the correction
range as required. Never call an earlier failed review clean or increase its
timeout silently. If the full integrated range remains incomplete, retain the
integration branch and report the blocker instead of merging it.

The first integrated snapshot `ff9ac71` completed all three selected items through
an unchanged-input resume, with no tool failures and one cleanup-diagnostic
finding. Its original timeout remains failed evidence. The correction preserves
the primary error/stale outcome and adds passed/failed/stale cleanup regressions.
Review this correction from `ff9ac71`; do not restart the whole initial diff or
relabel its finding-bearing report as clean. Retain both complete initial-review
and clean correction-review reports as the manually inspected review sequence.

After this review sequence completes, use a disposable PostgreSQL database with a
standalone `test` name segment and database/role creation privileges. Supply
`--review-report` with the actual wrapper report path. Run:

```sh
set -e
review_summary=$(./scripts/review-slice.sh --from ff9ac71)
review_report=$(printf '%s' "$review_summary" | node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(0,"utf8")).reportPath)')
pnpm dev:validate --reason integrated-acceptance --from ff9ac71 \
  --review-report "$review_report"
```

The gate is bound to the final clean correction range and current snapshot. It
does not independently certify a multi-report review chain; that sequence must
also be inspected. The variable holds the actual unique wrapper report path;
do not manufacture a report or relabel correction-only evidence as full-range.
Database setup and cleanup are documented in
[development-validation.md](development-validation.md).

Only `status: passed` with `acceptance: true` establishes the consolidated local
gate. It does not prove CI, a real provider, operator readiness, or production.
No remote push is part of D06.
