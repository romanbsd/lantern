# Observed conversion follow-through

## Outcome and authority

After an operator binds a reviewed observational plan to one exact listing
proposal, Lantern may track subsequent **separately approved and verified** Google
Play publication using existing mission checks and collectors. Tracking is not
publication approval, experiment launch, a randomized experiment, or permission
to scale, message customers, release builds, or promote validated memory.

This extends the existing plan preparation/binding path. It reuses PostgreSQL,
canonical experiment JSON, immutable publication evidence, the existing Play
export collector and durable mission ticks. No new service, database, queue,
provider, dependency, or manually maintained scheduler is needed.

## Frozen link and source proof

Explicit binding selects a same-application Google Play proposal and freezes its
ID and target-content SHA. The bind request includes both, so a lost response
cannot turn retry into a different publication target. Verify the proposal's
canonical target digest and scope on the server. Do not infer links from prose.

Starting a window requires the complete canonical publication chain:

- Exact scoped proposal and target match in the frozen action request and result.
- Action succeeded, request digest is canonical, approved-request digest matches,
  and its scoped approval is approved for that action and exact request digest.
- Publication result is valid, committed, and read-back verified by the existing
  adapter. A no-op, failed, executing, or uncertain mutation is not publication.
- Response evidence and resulting snapshot resolve in the same application;
  evidence links to the action and snapshot, source/content hashes match, and the
  snapshot matches the target and response revision. Provider-reported success
  alone is insufficient.
- Binding predates the canonical publication approval/dispatch, not merely the
  completion of readback. Competing matching publications or later
  publications/uncertain mutations cannot silently retarget the experiment.

If persistence fails after provider commit, classify it as reconciliation needed.
Do not replay the mutation or synthesize a successful publication receipt.

## Window, progress and readout

Start with the first full UTC day following verified publication; exclude its
partial day. Freeze the start/end and publication IDs once. The plan's existing
duration and minimum visitors remain unchanged. Do not stop at the first apparent
win or alter criteria afterward. Show progress while collecting through the fixed
horizon, then record an observational readout.

Only closed, exact daily ratio/visitor/acquisition observations from the frozen
same-app series, Play provider, v4 normalization, matching raw artifact and window
are admissible. Validate exact integer counts and ratio consistency. Choose
canonical revisions without summing duplicate exports. Missing days, malformed or
ambiguous sources, open windows and stale collection remain explicit.
Valid zero-visitor exports retain their measured visitor/acquisition counts in
the canonical store-wide series, without inventing a measurable conversion ratio.
Historical immutable daily evidence does not become false solely because its freshness TTL
expires; distinguish missing current collection from historical validity.

Persist source IDs and deterministic progress/readout on the experiment via one
transactional service. Concurrent ticks and repeated input must not duplicate
events or terminal outcomes. A terminal readout is retained rather than silently
recomputed by later exports. Corrections require explicit additive follow-up.

At the fixed horizon, report observed target met/not met only with complete usable
data and the precommitted sample; otherwise report inconclusive with reasons.
Known overlapping publication or an uncertain mutation is a confound. Untracked
external changes remain an attribution limitation. Never label pre/post movement
a causal win. Learning is a source-linked advisory statement on the canonical
readout, not automatically validated cross-app memory. Existing experiment status,
approval and causal decision/materialization policy are untouched.

### Allow for delayed exports

Play exports can lag by several days. New bindings disclose and freeze a seven-day
reporting grace after the measurement-window end. Missing closed days wait for
exports during that grace; they become inconclusive if still missing at the
reporting deadline. A complete fixed-window dataset may be evaluated once its
window closes. Never count traffic from the grace period or extend the measurement
window to reach the minimum sample. The deadline is exactly seven UTC days after
the exclusive measurement end, at 00:00 UTC, not the end of that calendar day.

## Worker and dashboard

Mission checks reuse configured read-only collection and recheck persisted
publication/readout state. Once a bound observed plan is being tracked, do not
start another paid researcher/ASO loop merely to update its counters. Respect app
pause, platform stop, cancellation and existing collector grants/budgets.

Learning shows the selected publication target and its hash, waiting reason,
window/days remaining, visitors versus minimum, source coverage, and terminal
outcome/advisory learning. Binding must retain identity across ambiguous retries
and remounts. Missing publication is a waiting prerequisite, not a fictitious user
input request. Publishing remains a separate exact approval flow.

## Acceptance and adverse cases

Test real PostgreSQL transactions and actual handler/UI paths. Cover foreign
proposal/action/approval/evidence/snapshot scope, changed target/request hashes,
no-op and ambiguous publication, missing readback proof, post-commit persistence
failure, duplicate/concurrent ticks, UTC fractional publication times, open days,
duplicate/revised exports, unmatched count provenance, missing days, low traffic,
publication confounds, and retained terminal output. Assert persisted source IDs,
no unexpected external dispatch, no automatic binding/publication, and unchanged
experiment lifecycle/causal decision authority.

Independent committed-range review and applicable high-risk validation precede
deployment. A disposable fixture proves the future publication-to-readout path;
the live Mycologist pilot remains unpublished until separately approved.
