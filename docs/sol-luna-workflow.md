# Sol / Luna development workflow

Use the reusable [skill](../skills/sol-luna-workflow/SKILL.md) with
[the Lantern profile](../workflow.lantern.json). GPT-6.1-Sol owns research,
specification, architecture and integration; GPT-6-Luna high implements bounded
briefs. Jev provides advisory readiness, decomposition, recovery and review
routing. OpenCodeReview is a mandatory committed-range gate for implementation
and fixes; incomplete review never accepts a slice.

Independent Luna workers can run concurrently in
[separate Git worktrees](../skills/sol-luna-workflow/references/parallel.md), with
their own branches, child claims and generated profiles sharing the canonical
board. Sol sequences dependencies and integrates reviewed branches serially.

[Accounting and learning](../skills/sol-luna-workflow/references/accounting.md)
records phase/task elapsed time, available reported tokens, OCR attempts/rounds
and issue severity, plus expected versus actual effort. Verified findings feed
the next spec through scoped AGENTS rules, Hindsight rationale and
[planner lessons](planner-memory.md). Missing measurements remain unknown.

See [setup and invocation](../skills/sol-luna-workflow/references/setup.md),
[operating procedure](../skills/sol-luna-workflow/references/procedure.md), and
[design/reuse decisions and adverse cases](sol-luna-workflow-spec.md).

The profile complements [the board protocol](local-task-board.md),
[development workflow](development-workflow.md),
[seam recipes](development-seams.md) and
[serialized acceptance](development-validation.md). It adds no runtime service,
production authorization or second board. Project-specific tests, real PostgreSQL
suites and live evidence requirements still apply to the relevant change.

Start a new Sol session after installation and say:

> Use $sol-luna-workflow with workflow.lantern.json for <outcome>.

The helpers deliberately do not run an unattended loop or auto-execute model
advice. Sol owns state freshness, worker assignment, review and actual board
transitions. This preserves the user-selected Codex skill execution model.

The helper's doctor checks local prerequisites and key presence; it does not
test Jev service or network availability.
