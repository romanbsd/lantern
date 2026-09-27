# M14-S03a — Approval-gated GrowthBook experiment actions

Implement the governed loop from a Lantern experiment proposal to bounded
GrowthBook REST mutations, then back into evidence. Create uses two durable
provider steps to establish a standalone experiment and linked feature.
GrowthBook stays the runtime evaluator.

Operator entry: `growthbook_experiment.propose`.

Shared collision points: `packages/contracts/src/operator.ts`,
`packages/server/src/operator-command-service.ts`,
`packages/server/src/app.ts`, `packages/agent-runtime/src/worker.ts`, and
migration `0059_growthbook_experiment_actions.sql` (0058 is used by the
Daytona sandbox worktree).

Operations, credential split, reconciliation, and proof limits are in
[growthbook-experiment-operations.md](growthbook-experiment-operations.md).
