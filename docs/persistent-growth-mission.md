# Persistent growth mission

Publishing remains approval-gated. Public Play data is not Play Console
conversion data. A finished draft is not an executed experiment or measured
learning. Existing application/workspace budgets and kill switches still apply.

## Outcome

An enabled application schedule drives a bounded mission without a chat session.
The existing scheduler/pg-boss worker owns wake-ups; scoped agent runs and
immutable evidence own progress. No second workflow database or process is added.

Every five minutes the deterministic mission checks its persisted children:

1. Capture the configured production Google Play listing and up to 20 recent
   public reviews. Strip reviewer identities and redact review text.
2. Research the captured evidence and available canonical measurements. Produce
   prioritized, falsifiable opportunities, explicitly identifying missing data.
3. Have the ASO role prepare a concrete before/after listing draft, measurement
   plan and prerequisites. It may propose an action through existing policy;
   it cannot publish or bypass approval.
4. Expose the completed reports, current state, blockers and next observation
   time. Refresh public evidence weekly. Do not repeat model work when public
   evidence is unchanged and no new canonical measurement is available.

`draft_ready` means a saved recommendation, not an approval record. Until a
verified listing proposal exists through the existing listing service, the
mission cannot submit a store mutation. This first read-only mission removes
external/billed tool and delegation grants and strips action/delegation proposals
deterministically. It does not authorize publishing by interpreting model text.

The first version does not claim automatic experiment enrollment or causal
attribution. Private measurement collectors and approved publication continue
through their existing services; missing access is a visible blocker for
measurement, not a fabricated zero. Future cycles must use current authoritative
evidence/measurements, not merely rerun the original prompt.

## Persistence and bounds

Schedule input contains an immutable mission UUID, start time, objective and
observation interval (default seven days). Child idempotency keys include the
application-scoped mission/cycle/stage. The child request is stable across ticks,
including lineage. At most one stage is admitted per tick; active prior children
prevent overlapping cycles. Failed, cancelled, waiting or ambiguous children
stop automatic advancement and remain linked for operator resolution. Disabling
the schedule stops new ticks; application controls independently gate execution.

Public reads use a maintained typed adapter with bounded page size, timeout and
no immediate retries. The worker may retry transient safe reads with its bounded
backoff; permanent errors and exhausted retries require operator inspection.
The pinned [public Play library](https://github.com/MrAdex77/google-play-scraper)
is `@mradex77/google-play-scraper` 1.4.1 (latest registry version checked at
implementation). Model turns use the existing Eve executor, per-turn bounds,
workspace/application reservation ledger and result processor. No model/provider
configuration, spending ceiling or publication permission is raised by a mission.

## Dashboard and operations

Application Overview shows the mission schedule, latest persisted decision,
child links, missing-access notices and next wake-up. Start/stop uses the existing
audited schedule command path. Completed research and ASO drafts remain directly
readable even after the mission is paused.

## Failure matrix / verification

- Missing scope/package, foreign child or company mismatch: refuse before I/O.
- Kill switch, paused application, cancellation: no new external/model work.
- Two ticks/restart after child enqueue: reuse one stable child operation.
- Provider failure/uncertain completion: visible blocked state, no blind replay.
- No public reviews: successful empty sample, not failed collection or zero users.
- Missing conversion metrics: explicit access gap; no asserted uplift.
- Unchanged evidence: no repeated paid drafting; measurement changes can reopen it.
- HTML/prompt injection: untrusted evidence, escaped display, deterministic policy.
- Budget refusal: existing ledger prevents provider dispatch; mission links failure.

Verify focused handler/adapter/UI tests plus real PostgreSQL mission lookups and
restart-safe idempotency. Deploy the actual worker/CMS image and observe the
public collection → research → draft transition with publication disabled.
