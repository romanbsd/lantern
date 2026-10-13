# W02g — Keep completed work through a canonical recovery

This slice does not enable the production persistent world, exercise RunWisp
process interruption or close W02. It fixes an output/cursor checkpoint gap and
proves the canonical worker, binding, budget and audit seams against PostgreSQL.
The Eve stream and queue delivery are deterministic test ports, not native
host or provider evidence. No live provider requests or external writes.

## Outcome and owned seams

When an Eve stream disconnects after producing output but before its session
boundary, a fresh host/worker must continue the original session from its saved
cursor, preserve completed output and known cost, and complete the original run.
It must not create a replacement turn or reservation. Consequential lifecycle
events must remain scoped and present in the durable audit and message stores.

`EveHost.consume` is the authoritative event interpreter. Save output, failure
and turn identity in the same binding checkpoint as the cursor; restore them
only on active-session continuation. A nullable `completedMessage` binding
field (migration 0087) keeps text independent of a structured result, including
scalar/string results: newer text replaces earlier text but never overrides a
structured result. A new `turn.started` clears old output
and failure state. Reuse existing stores and migrations, not a parallel ledger.

Apply migration 0087 through the normal migration runner before starting the
updated worker. In the pinned PostgreSQL driver, `sql.json(null)` binds SQL
NULL: `COALESCE` cannot clear old structured output or failure. All three
interpreted nullable fields use explicit presence checks (`CASE`): omitted
fields preserve state, explicit null clears it, and stale cursors cannot
resurrect old values. The upgrade regression retains the historical 0085→0086
boundary while deriving the full later pending migration list from disk.

## Adverse-case matrix

| Case                                                   | Required result                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| Disconnect after structured result or text message     | Durable output and cursor; original-session continuation; no start/send |
| Failure checkpoint commits but acknowledgement is lost | Preserve failure; never reinterpret boundary as successful work         |
| A new turn follows an old checkpoint                   | Clear prior output/error without discarding session-wide usage          |
| Settlement fails after terminal output                 | Retain binding; retry settles same reservation without Eve dispatch     |
| Cancellation arrives after provider completion         | Preserve output, settled spend and cancelled-after-execution audit      |
| Different application requests existing run binding    | Refuse without replacing session or changing original ledger            |
| Binding exists without known session identity          | Fail closed; do not create a replacement or replay tool effects         |

## Validation boundary

Run focused unit tests and the guarded PostgreSQL integration suite first.
Then complete configured OCR for the committed source range before running
one serialized build/PostgreSQL/quality acceptance pass with attached review.
Production/native recovery still requires the separately governed Ubuntu
RunWisp interruption, application/run context, cancellation and ambiguous
external-effect proof. Delivery wave remains 1/8; live certificates remain 0/6.

Implementation and acceptance are in progress.
