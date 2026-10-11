# M13-S01ae — Record diagnostic gap attribution

An authenticated operator may attribute a unique gap-derived candidate as an
immutable human judgment. This does **not** accept a publication, change the
action state, release funds, clear account quarantine, or authorize another POST.
A lease expiry and a matching status cannot prove the original writer stopped.
Verified gap acceptance therefore remains a separately reviewed future slice.

## Implementation boundary

Reuse the attribution command, service, store transaction and Payload form. Gap
requests explicitly bind `dispatchGapId` as well as the canonical observation
digest. Their receipts carry `gapProvenance` with the local-gap kind, exact gap ID
and `providerResultId: null`. Existing provider-result receipts retain their
immutable shape. A late provider result never upgrades a gap receipt.

The store checks active application, current reconciling attempt, exact action
digest, unique candidate, scoped immutable gap and dispatch identity before
atomically recording evidence and the existing domain event. Replays confirm the
original actor/input-bound receipt before consulting mutable current state.
Audit confirms the source and unchanged authority without logging the reason.

An additive migration validates source-aware attribution at the canonical JSON
path and keeps acceptance limited to actual provider-result observations. Payload
labels the judgment diagnostic-only and requires acknowledgment; saved request
identity survives ambiguous retries and changed display props.

## Adverse-case and acceptance matrix

- Valid v1 and v2 judgments persist exactly once; actor/input/digest conflicts
  refuse. Missing, foreign, changed-attempt and non-unique sources refuse.
- A gap ID is mandatory for v2 and forbidden for v1; forged source receipts and
  alternate JSON paths cannot bypass SQL guards.
- Late results leave gap provenance unchanged. A diagnostic receipt is refused
  by acceptance before any provider access, and direct acceptance evidence is
  refused by SQL. Publication/action/budget/account-guard state is unchanged.
- Actual operator-form tests retain the saved gap/request across ambiguity and
  validate matching receipts; authenticated relay and real PostgreSQL tests prove
  atomic evidence/event persistence and refusal side effects.

Run focused checks first, then committed-range configured OCR and a stable
build → serialized PostgreSQL → quality/VCR run. Fixtures are not live Mastodon
or VPS evidence.

## Review decisions

The implementation range `9e64dac..6723f82` received native coverage of all seven
selected production files. Three UI findings were actionable: remove a redundant
source check already guaranteed by the canonical schema, avoid render-time ref
reads, and replace nested ternaries. Saved attribution source now lives in React
state; the request ref is used only in event handlers. A local adversarial check
also found that confirmation must compare both input key sets, refusing an extra
gap ID in a response to a no-gap request. Actual-form tests cover that refusal and
preservation of the saved operation. Failed/budget-exhausted review attempts stay
recorded separately; they are not clean coverage or acceptance.
