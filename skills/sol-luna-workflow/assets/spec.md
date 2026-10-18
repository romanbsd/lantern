# <Outcome / slice>

## Outcome and scope

User outcome, non-goals, authority, open questions, and completion evidence.

Effort/value: easy / moderate / hard; expected minutes (or unknown); implement /
split / defer with rationale. Compare useful outcome against implementation,
review and maintenance effort. State uncertainty; do not turn an estimate into a
guaranteed delivery time. Read relevant verified planner lessons before drafting.

## Existing tools and evidence

Source links/versions, current project seams, prior decisions verified against
source, alternatives considered, reuse versus extension decision.

## Contract and implementation plan (Sol)

Inputs/outputs, invariants, authoritative service/store, production callers,
failure behavior, exact owned files, dependencies and integration order.

## Adverse-case matrix (before implementation)

| Trigger                                     | Expected domain state and side effects | Independent test evidence |
| ------------------------------------------- | -------------------------------------- | ------------------------- |
| Normal path                                 | <observable outcome>                   | <command/assertion>       |
| Invalid input / missing scope               | <refusal without side effects>         | <negative case>           |
| Dependency failure / cancellation / retry   | <bounded behavior>                     | <case>                    |
| Concurrency / stale state / malicious input | <behavior>                             | <case>                    |

## Bounded cards

Per slice: spec link, scope/owned files, required existing dependency ids, worker
brief, base/worktree, acceptance commands, mandatory OCR and integration exit.
Board owns mutable status; do not duplicate status here.

## Acceptance and limits

Focused checks; project quality/build and real-service checks when relevant;
committed original/fix-range OCR with complete exact coverage and no failed tools;
local review of excluded tests/docs; integration evidence. Distinguish local tests
from live-service and production proof. Specify a deliberate Jev call budget.

After acceptance: phase/task time, reported token coverage, OCR rounds and issues
by severity, unexpected rework, verified root causes and preventive spec changes.
Route lessons to the appropriate project artifact; test them on a comparable task.
