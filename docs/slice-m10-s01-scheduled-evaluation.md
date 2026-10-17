# M10 — Scheduled precommitted experiment evaluation

## Operator outcome

Configure a durable schedule to read a precommitted provider result and record an
evidence-linked stop/continue/scale decision without manually copying evidence IDs.
The decision remains a ledger judgment: materialization and provider flag changes
still require their existing explicit operator/approval workflows. No LLM,
statistics engine, additional queue, database pool or memory authority is added.

## Authority and execution

New capability `experiment.evaluate` accepts an experiment ID and a nested
existing lifecycle measurement collection input (connection ID, plan key,
immutable revision and look index). Existing schedule commands, dispatcher,
pg-boss run admission and operator Runs/Schedules views provide durable execution.
The Learning decision ledger remains the operator's review/apply surface.

Before provider I/O, validate the scoped experiment binding against the exact
committed plan revision/connection, require an active experiment, and require the
precommitted conversion window to have closed. Use the existing collector and
measurement admission unchanged for provider configuration, evidence provenance,
peeking, sequential windows and result integrity. Never accept arbitrary dates,
statistics, an action, or evidence IDs supplied by the schedule.

Hydrate the admitted result canonically by evidence ID and verify its plan,
connection and application against the pinned request. Map only admissible,
fresh `candidate_win`, `continue`, and `stop_harm` readouts to scale, continue and
stop respectively; inconclusive/unsafe readouts produce an explicit no-decision
run result. Scale requires the canonical experiment-decision evidence permission;
continue/stop record the canonical verdict without granting downstream use.
Human decisions retain their existing policy semantics.
The shared policy rechecks automatic-stop freshness at the actual decision time,
not just before dispatch, and records the `1.1.0:scheduled` policy variant. Human
safe stops retain their deliberate freshness exception.

Share the current decision service between HTTP and workers by moving its
implementation into agent-runtime, with no duplicate policy or persistence.
Stable decision request identity derives from application, experiment and admitted
snapshot, never from the scheduler occurrence or retry. Existing decisions for a
snapshot win; races cannot overwrite a manual judgment. Replay the service's own
request to repair audit confirmation after an ambiguous completion.
Decision request digests now bind actor kind and identity. Backward-compatible
replay of pre-upgrade digests is intentionally unsupported during active
development: an old request ID can conflict after deployment. Inspect its existing
ledger decision instead of resubmitting or treating that conflict as a failed
original write. No compatibility path may silently reattribute a human decision.

Durable run output and audit record experiment/plan/look, canonical snapshot,
evidence and decision IDs and disposition. Never log provider bodies or secrets.
Cancellation observed before decision submission preserves admitted evidence but
records no new decision. If it races a completed write, retain that actual
decision and result; unexpected persistence/audit faults fail visibly.

## Adverse-case matrix

| Case                                                           | Required outcome                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Valid win/continue/harm                                        | Canonical scale/continue/stop ledger record; no materialization/provider write |
| Unknown/foreign experiment or mismatched bound plan/connection | Refuse before provider dispatch                                                |
| Unclosed/off-cadence look                                      | No early read or accepted peeking decision                                     |
| Inconclusive, inadmissible or missing decision permission      | Explicit no-decision result with evidence references                           |
| Stale/future readout, including harm                           | No automatic accepted decision                                                 |
| Duplicate occurrence or crash/retry                            | Same admitted snapshot has at most one decision; audit replay remains possible |
| Existing human decision or concurrent decision race            | Preserve original decision and report it; never replace it                     |
| Cancellation before/after collection                           | No new decision; retain completed collection evidence                          |
| Invalid/unhydratable collected result, audit or storage fault  | Fail visibly; no fabricated success                                            |

## Acceptance

Exercise production collection/admission/service/store paths with fixtures and
real PostgreSQL, including concurrent decisions and application isolation. Test
worker registration, authenticated schedule/run capability admission and operator
decision visibility. Complete configured OCR with unchanged provider/model and
limits, inspect excluded tests/docs, then run stable production build, serialized
PostgreSQL and full quality gates before local integration. Credentialed live
provider and systemd proof remain separate validation tasks.

## Operator setup

Bind an experiment to an existing immutable measurement plan in Learning. Create
a schedule through the authenticated schedules API using role `growth-analyst`, capability `experiment.evaluate`, and
recipient `experiment-evaluator`. Its input is the following shape; choose the
actual IDs and a revision/look already committed for that application:

```json
{
  "experimentId": "22222222-2222-4222-8222-222222222222",
  "collection": {
    "connectionId": "11111111-1111-4111-8111-111111111111",
    "planKey": "activation-holdout",
    "planRevision": 1,
    "lookIndex": 1
  }
}
```

Schedule after that look's conversion window closes. Use one pinned look per
schedule; repeats can reconcile/replay that look, never invent another interim
analysis. Inspect the run's disposition and the Learning decision ledger before
explicitly applying any accepted decision.
