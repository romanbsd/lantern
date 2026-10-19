# W05a — Mastodon terminal-proof design

**State: design only; blocked on runtime evidence.** Task 59 asks whether a
quarantined Mastodon dispatch can be proven terminal before a human accepts a
candidate as the historical result. Current Lantern records do not prove that
the dispatching worker stopped, that no database writer from that worker can
still commit, whether Mastodon committed a request, or whether a matching status
was created by this original attempt. Keep the action reconciling and the
account guarded when proof is unavailable. This document proposes a protocol
and future acceptance tests; it does not claim the protocol is implemented or
executed.

No second publication request is authorized. A local process stopping can rule
out that process issuing a later request after termination, but cannot prove
whether Mastodon accepted bytes already sent. A missing or inconclusive provider
read is not proof of non-commit.

## Current production path and proof gap

There is one production Mastodon publishing adapter registration in the worker
([`worker.ts`](../packages/agent-runtime/src/worker.ts#L324-L333)). It wires the
publisher to `createMastodonDispatchRecorder`
([`social-publisher-actions.ts`](../packages/agent-runtime/src/social-publisher-actions.ts#L907-L925)).
The publisher reaches `postStatus` at the provider boundary
([`social-publisher-actions.ts`](../packages/agent-runtime/src/social-publisher-actions.ts#L639-L685));
the adapter sends `POST /api/v1/statuses` with the action idempotency key
([`mastodon.ts`](../packages/adapters/src/mastodon.ts#L832-L855)).

The single bounded retry is the explicit rate-limit case: a definite 429 with a
short enough `Retry-After`, followed by revalidation, may dispatch once more
with the same idempotency key
([`social-publisher-actions.ts`](../packages/agent-runtime/src/social-publisher-actions.ts#L864-L897)).
It is not an ambiguous-outcome retry. A recorded uncertain result or an
unresolved publication blocks a later dispatch. Task 59 must preserve that
policy.

Before invoking the provider, the recorder persists a `dispatch_started`
checkpoint. It writes `provider_result` only after the invocation promise
fulfills or rejects. If result persistence fails after local settlement, it may
write `invocation_settled`, explicitly marked local-only and with provider-result
confirmation unconfirmed
([`mastodon-dispatch.ts`](../packages/agent-runtime/src/mastodon-dispatch.ts#L94-L127),
[`mastodon-dispatch.ts`](../packages/agent-runtime/src/mastodon-dispatch.ts#L159-L243),
[`mastodon-dispatch-store.ts`](../packages/db/src/mastodon-dispatch-store.ts#L53-L91)).
Neither a start record nor local settlement establishes that the provider
request did or did not commit.

The execution lease is a fixed-duration UUID and attempt count. There is no
heartbeat or lease renewal in the external-action runtime; expired-lease
recovery clears the lease and moves ordinary external mutations to
`reconciling` ([`external-action-store.ts`](../packages/db/src/external-action-store.ts#L313-L384),
[`external-action-store.ts`](../packages/db/src/external-action-store.ts#L421-L471),
[`worker-config.ts`](../packages/agent-runtime/src/worker-config.ts#L128-L145)).
The action-row completion path checks the lease ID, so a stale owner cannot
change the action after the lease is cleared. The provider-result checkpoint
path is separate: `finish` locks the original start and may append a late result
after lease expiry, without checking current action state or lease
([`external-action-store.ts`](../packages/db/src/external-action-store.ts#L565-L599),
[`mastodon-dispatch-store.ts`](../packages/db/src/mastodon-dispatch-store.ts#L385-L423)).
That late result is intentionally retained.

Quarantine and `finish` serialize on the start checkpoint. If the result commits
first, quarantine refuses. If quarantine commits first, a later `finish` may
still append the actual result; the gap remains an immutable record of what was
missing when quarantine ran ([`mastodon-dispatch-gap-store.ts`](../packages/db/src/mastodon-dispatch-gap-store.ts#L87-L123),
[`mastodon-dispatch-gap-store.ts`](../packages/db/src/mastodon-dispatch-gap-store.ts#L147-L190),
[`mastodon-dispatch-store.ts`](../packages/db/src/mastodon-dispatch-store.ts#L385-L423),
[`slice-m13-s01ac-mastodon-dispatch-gap-quarantine.md`](slice-m13-s01ac-mastodon-dispatch-gap-quarantine.md#late-results-and-persistence)).
Gap-bound reads are diagnostic, and gap attribution is not publication
acceptance. The existing acceptance path requires a real provider-result
observation; gap observations have no provider-result ID
([`slice-m13-s01ad-gap-bound-recovery-reads.md`](slice-m13-s01ad-gap-bound-recovery-reads.md#shared-provenance-model),
[`slice-m13-s01ae-diagnostic-gap-attribution.md`](slice-m13-s01ae-diagnostic-gap-attribution.md#implementation-boundary),
[`mastodon-recovery-acceptance-store.ts`](../packages/db/src/mastodon-recovery-acceptance-store.ts#L220-L260)).

Shutdown is not a current proof seam. `ExternalActionRuntime.stop()` clears its
poll timer but does not await an in-flight `drainOnce`; worker shutdown calls it
before cleanup ([`external-action-runtime.ts`](../packages/agent-runtime/src/external-action-runtime.ts#L205-L220),
[`worker.ts`](../packages/agent-runtime/src/worker.ts#L834-L900)). The deployed
systemd unit has a stop timeout and restart policy, but Lantern does not persist
an attestation binding a specific unit invocation or process incarnation to an
action generation ([`lantern-worker.service`](../deploy/systemd/lantern-worker.service#L6-L18)).
An abort request, timeout, lease expiry, shutdown log, or local settled promise
therefore cannot be treated as independently verified quiescence.

## Proposed proof protocol

The following is a future design candidate. Its prerequisites do not exist in
the current runtime; until they do, the only supported result is continued
reconciliation.

1. **Bind a durable invocation generation.** Before dispatch, create a
   monotonically increasing generation bound to the application, company,
   action, canonical request digest, attempt, lease ID, admission ID,
   dispatch-start ID, and worker incarnation. Persist the generation in the
   admission and start records. Every new dispatch and pre-POST authorization
   must check that the generation is current and unfenced. A restarted worker
   must never reuse an earlier generation or turn an old start into permission
   to send.
2. **Fence new dispatch, then stop the exact incarnation.** A trusted host
   supervisor, separate from the publisher worker, records a fence request for
   that exact generation and stops the matching service invocation/cgroup. It
   produces immutable attestation tied to the same boot ID, systemd invocation
   ID, process start identity, action tuple and generation. The attestation is
   valid only when the intended incarnation is inactive and its cgroup is
   empty. A stop signal or timeout without that terminal state is insufficient.
3. **Establish database writer quiescence.** Each worker database connection
   must carry its incarnation/generation identity. After the process stop, a
   database barrier must serialize with checkpoint writers and establish that
   no transaction from that incarnation remains in flight. Read the start,
   all provider-result checkpoints and local-settlement checkpoints after the
   barrier. If a late provider result committed, preserve it and route to
   result-bound recovery; it cannot be hidden by the gap or attestation. The
   barrier must make a queued pre-stop writer visible before acceptance can
   proceed.
4. **Read the provider after quiescence.** Only after the host attestation and
   database barrier are valid may recovery perform a fresh, bounded official
   GET. Verify the currently connected account on the expected host and fetch
   the exact observed status ID. Compare the complete validated status digest,
   account ID, normalized approved plaintext/content digest, status URL and
   provider publication time against the original action and dispatch intent.
   Require exactly one candidate. The status time must be in the fixed window
   from 30 seconds before the committed dispatch start through the earlier of
   120 seconds after that start or 30 seconds after read completion, consistent
   with the existing reconciliation window
   ([`mastodon-reconciliation.ts`](../packages/agent-runtime/src/mastodon-reconciliation.ts#L137-L160),
   [`slice-m13-s01y-mastodon-reconciliation-observations.md`](slice-m13-s01y-mastodon-reconciliation-observations.md#production-path)).
   A unique match is still correlation: another actor can publish the same
   account and text within the same time window, and an incomplete listing can
   hide competing candidates. Require an independent, authoritative binding
   from this exact original attempt to the selected status, such as a verifiable
   provider receipt that binds the request idempotency key to the status ID, if
   such a receipt is available. Do not assume the status endpoint exposes one.
   Without a trustworthy attempt-to-status binding, keep the action
   reconciling even when account, content and time match uniquely.
   The GET must complete within the existing 15-second recovery deadline, and
   the verification must be no older than 30 seconds when committed, matching
   the current acceptance freshness bound
   ([`mastodon-recovery-acceptance-service.ts`](../packages/server/src/mastodon-recovery-acceptance-service.ts#L78-L103),
   [`slice-m13-s01ab-mastodon-verified-publication-acceptance.md`](slice-m13-s01ab-mastodon-verified-publication-acceptance.md#contract-and-authoritative-seam)).
5. **Compare-and-set acceptance.** In one transaction, take the existing
   application and action locks, then lock the exact dispatch start and
   generation in the quarantine-compatible order. Recheck the active
   application, action and attempt, request and admission digests, gap/start
   links, host attestation digest and freshness, database-barrier receipt,
   absence of a late provider result, the fresh GET digest, and the independent
   original-attempt-to-status binding. Require the action still be reconciling
   for that exact attempt. Atomically write official publication evidence and a
   separate human acceptance receipt, update the original action once with the
   provider reference and evidence, and append the existing event. Identical
   request replay returns its existing receipt; conflicting actor, inputs,
   generation, attempt or proof digest refuses.
6. **Keep uncertainty on every refusal.** Stale or foreign attestation,
   cgroup/session residue, changed generation, a result found at the barrier,
   no/multiple matches, stale GET, ID/account/content/time drift, unavailable
   provider, or a failed transaction leaves the action reconciling and the
   account guard in force. A no-match is not evidence of non-commit. None of
   these outcomes creates another publication POST or releases controls,
   budgets or held funds.

The host attestation proves only that this Lantern process incarnation and its
database writers are quiescent. It does not prove Mastodon did not process an
already-sent request. A positive, fresh status read may support acceptance of
the historical publication only when the independent attempt-to-status binding
is also available; a negative read cannot authorize a retry. The current
runtime lacks that binding for a quarantined dispatch, so the proposed positive
acceptance path remains blocked unless a future authoritative source supplies
it.

## Kill-point and adverse-case matrix

| Kill point or race                                                         | Possible durable evidence                                         | Required future behavior                                                                                                     |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Before dispatch-start commits                                              | Admission may exist; no start may be visible                      | Do not infer a provider result or gap identity. No acceptance.                                                               |
| Start committed, before the POST call                                      | Exact `dispatch_started`; no provider result                      | Treat provider outcome as unknown. Require the same generation's quiescence proof and positive fresh GET.                    |
| During POST send, provider processing or response wait                     | Start only, or result may be pending                              | Abort, timeout and lease expiry do not decide the provider outcome. Never send a second POST.                                |
| Response received, result checkpoint not committed                         | Start; possibly local `invocation_settled`                        | Settlement is not remote proof. Quiesce writers; preserve any eventual provider result; require fresh GET.                   |
| `finish` races quarantine                                                  | Result may commit before or after the gap                         | If result is found, use result-bound recovery. Keep the immutable gap as historical inference.                               |
| Worker restarts after lease expiry                                         | New process has a distinct incarnation                            | It cannot inherit dispatch authority for the old generation. A new generation may not publish this action while reconciling. |
| Old generation attempts another dispatch                                   | Old admission/start is present                                    | Reject before POST; preserve no-replay policy.                                                                               |
| Attestation is stale, foreign, incomplete or names another unit invocation | Host evidence does not match the scoped tuple                     | Refuse before provider acceptance; preserve reconciling state.                                                               |
| Late provider result appears at the database barrier                       | Exact provider-result checkpoint exists                           | Preserve it and route to result-bound recovery; refuse gap-derived acceptance.                                               |
| GET is stale, unavailable, malformed or has no match                       | No valid positive provider identity                               | Remain unresolved. No-match does not prove non-commit.                                                                       |
| GET has multiple, reused-ID, foreign-account or changed-content matches    | Identity is ambiguous or differs from approved intent             | Refuse acceptance; create no success evidence or action transition.                                                          |
| Another actor posts the same account/text within the time window           | No evidence binds the status to this original attempt             | Refuse acceptance; content/time uniqueness is not causal attribution.                                                        |
| Candidate listing is incomplete or pagination is truncated                 | Unseen competing statuses may exist                               | Refuse uniqueness; keep the action reconciling.                                                                              |
| Two acceptances race                                                       | Same or conflicting request IDs/inputs                            | Identical requests converge on one receipt; conflicts refuse; one success event at most.                                     |
| Process is killed after request bytes were sent                            | No later local POST writer, provider outcome may still be unknown | Do not interpret OS termination as remote non-commit. Only positive official read can support historical acceptance.         |

## Future executable acceptance assertions

The protocol is not established by fixture tests or source inspection alone. Once
the supervisor, generation and database-barrier seams exist, acceptance needs
controlled process and real-PostgreSQL tests that exercise these production
paths:

- Inject termination at each row in the matrix. Assert provider call count,
  persisted start/result/gap/settlement records, action state, acceptance
  evidence and account guard against an independent expectation.
- Hold `finish` on the start-row lock while quarantine and the barrier race it.
  Prove either the result is visible before the barrier succeeds or the barrier
  cannot complete; then prove no old-generation writer can commit afterward.
- Restart the worker and replay old admission, start, lease, generation and
  attestation identities. Assert every old-generation dispatch is refused
  before the provider POST; current valid recovery reads do not call POST.
- Test no, multiple, stale, foreign-account, reused-ID, changed-content,
  changed-time and incomplete-listing GET candidates with all unrelated proof
  preconditions valid. Include a controlled unrelated manual status with the
  same account/text/time as the attempted publication.
  Assert the intended refusal, unchanged reconciling action, retained account
  guard, no success receipt/event, and zero additional POSTs.
- Require an independently authenticated provider receipt binding the original
  attempt/idempotency key to the candidate status. Test missing, foreign,
  altered and mismatched bindings; absent an authoritative binding source, the
  positive acceptance case remains blocked. Make no claim that an upstream
  Mastodon API exposes such a receipt.
- Race identical and conflicting human acceptances. Assert one official
  publication identity, one acceptance receipt, one action transition and one
  success event at most; transaction failure leaves none of those partial
  effects.

These are required future tests, not completed results. The current source has
no durable worker-incarnation attestor, database quiescence barrier or
original-attempt-to-status binding for a quarantined dispatch, so this spec
cannot demonstrate the Task 59 exit. W05 remains quarantined and Task 59 remains
open until those proof prerequisites exist and their adverse cases pass.
