# Frozen review endpoints and local review routing

## Scope and reuse

Implement user-selected roadmap proposals 2 and 6 from accepted base `6426c14`.
Reuse the existing shared OCR wrapper, profile command recipes, Jev scope/state
validation, exclusive receipt creation and atomic writer. No dependencies,
provider/model substitution, scheduler, preview API or global OCR lock.

Other agents own ongoing diagnostics/review work (112/116). Work in new isolated
branches; preserve those commits and their worktrees/claims. New review routing
extends the already merged diagnostics helper without changing its error handling.

## Frozen endpoints

Capture full base/head commit SHAs once before the first preview. Both workflow
preview/review recipes carry `--from <base> --to <head>` with those same values;
examples and shipped profile templates must agree. Resolve the intended base
once rather than reevaluating mutable branch names after waiting. Existing CLI
compatibility remains: no new flag and no global ban on legacy invocations.

The shared OCR wrapper already resolves a range, checks clean source and dispatches
explicit SHAs. Add a source/HEAD recheck immediately before paid review dispatch,
after preview and graph readiness. If inputs moved or became dirty, retain failed
wrapper evidence and invoke no paid review. The guard also covers resumes. Keep
post-dispatch source validation and exact coverage/acceptance checks unchanged.

Regression cases use actual temporary Git checkouts: stable explicit endpoints
reach the fake review process; a new commit between separate preview and review
with the original explicit target refuses before spend; HEAD or dirty source
changes during injected preview/graph readiness cannot invoke review; unchanged
resume remains supported. Tests assert process arguments, calls and evidence,
not only helper invocation. Provider/model/settings are unchanged.

## Deterministic Jev review route

Review phase always routes to `sol_review` today. After normal profile/repository/
state/path validation and exclusive receipt creation, return a durable local
receipt before reading API-key availability, starting a timeout or calling fetch.
Use status `skipped`, reason `deterministic_review_route`, route `sol_review`,
actualModel/answers/usage null, and preserve project/task/phase/digest/time fields.
The configured requestedModel is configuration metadata, not a dispatched call.
No synthetic probabilities or token measurements. CLI returns exit 0 for this
known local decision; that is not OCR/implementation acceptance.

Wrong scope/state still refuses before creating a receipt. Existing receipts
remain exclusive and cannot dispatch again. Review skip works with or without a
key and even if fetch would throw; assert zero fetch calls and private persisted
receipt fields. Planning/implementation continue their existing capped provider
calls, uncertainty fallback, routing, usage validation and sanitized errors.
Remove only newly unreachable routing code, avoiding a wider question-schema change.

## Validation and delivery

Two disjoint Luna child slices: shared OCR guard/tests plus profile recipes;
Jev helper/tests. Sol owns combined skill/procedure documentation. Focused tests,
format/lint first; commit and review the stable integrated range with concise
context and explicit endpoints. Fix verified findings and review fix ranges.

Use an isolated coordinator with normal frozen dependencies, prepared exports
and the pinned app-market submodule/root-owned build helper before full canonical
build/PostgreSQL/quality acceptance. No lifecycle-disabled install. Record missing
native token data as unknown; use accounting begin/import-review. Preserve raw
review evidence and install only accepted scoped skill files with backup and
known-version checks. Closing telemetry alone never closes the task.
