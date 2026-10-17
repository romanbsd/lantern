# AppTweak cumulative project credit allowance

This slice closes the gap between AppTweak's per-request ceiling and a cumulative
application allowance. PostgreSQL owns the credit ledger; Payload displays it
and relays human accounting commands. Credits are quota units, **not currency**.
They do not replace the monetary budget or prove the provider's account balance.

## Configure and operate

In application setup's configuration editor, set `appTweakMonthlyCreditLimit`
to a whole number from 0 to 1,000,000,000. Missing or zero disables new collection.
The limit covers the whole application across its AppTweak account bindings,
so changing accounts cannot reset the project allowance. The period is a UTC
calendar month, not the provider's billing cycle. Existing scheduled templates
use the current configuration and healthy application connection at admission.

The keyword request's `maxCreditCost` remains an independent ceiling. Admission
reserves **that maximum**, not the cheaper price estimate. Used credits plus
outstanding holds cannot exceed the monthly cap at admission. A provider can
still report an overrun: Lantern retains it, charges the reported amount and
blocks further dispatch instead of hiding it or claiming the provider obeyed
the ceiling. Lowering a cap never erases existing use or holds.

Setup shows the period, cap, used/held amounts, available allowance, and bounded
unresolved-call diagnostics. Unknown usage is not zero. An unresolved old-month
call still blocks new collection after rollover, although historical charges
do not consume a new month's numerical allowance.

## Durable paid-call boundary

Each canonical agent-run UUID identifies one logical keyword batch, including
across process restarts. A recurring template may reuse its input key; distinct
scheduled runs have distinct UUIDs and reservations. Canonical input digest,
company, application, connection/account, adapter revision, configuration version,
estimate, reservation and timestamps are retained before dispatch.

Admission holds the application `FOR NO KEY UPDATE`, then the capability kill
lock and current policy rows. This serializes competing calls and configuration
changes without blocking policy writers' foreign-key `KEY SHARE` checks.

Calls, outcomes and settlements are append-only. The accounting view derives
balances from them rather than maintaining another mutable counter. Provider
outcome commits before settlement and before evidence/observations. A retained
successful result can repair evidence after a persistence failure without
rebilling. Replayed failures return the retained failure, never another request.
An intent without an outcome is **not dispatchable again**, even if a human later
reconciles its accounting. This deliberately treats a crash before network I/O
conservatively: human review may be needed for a call that never reached AppTweak.

Only explicit reported usage or a known local pre-dispatch rejection supplies
zero. Timeout, malformed/oversized response and missing metadata remain unknown
unless the bounded response contains a valid charge. Post-dispatch provider
failures are non-retryable; provider retryability is not billing replay safety.

## Human reconciliation

An authenticated operator may submit `apptweak.credits.reconcile` through the
existing Payload command relay, with a fresh diagnostic digest, verified actual
credits, usage-statement reference and reason. Setup offers this form when safe.
Unknown calls require a terminal run and elapsed call deadline; an independently
reported charge can be reviewed immediately. The command is an explicit human
attestation, **not provider proof**. No original paid call becomes retryable.

Reconciliation appends an identity-bound, idempotent receipt. Known accounted
charges cannot decrease. If late provider evidence arrives after an attestation,
the greater known charge wins and collection blocks until a fresh attestation
acknowledges that exact outcome. Raw billing references and reasons stay out of
operational/audit metadata. UI retries retain the exact intent and request key;
an ambiguous response does not create another accounting operation.
Successful UI acknowledgement checks the exact request/run/amount receipt.
Network errors, server faults and unverifiable acknowledgements retain the intent,
including across refreshed diagnostic digests. Definitive 4xx refusals unlock
the form so a corrected, newly identified attestation can be submitted.

## Verification and limits

Real-PostgreSQL tests exercise concurrent last-credit admission, restart/replay,
foreign application, changed input, cap disabled, unhealthy/disabled connection,
stale secret binding, controls, unknown usage, overrun, explicit zero, immutable
records, UTC rollover, stale reconciliation, actor-bound replay and late charges.
The worker regression checks one provider invocation and one evidence batch
across repeated execution of the same stored run. Authenticated transport and UI
tests cover refusal, safe audit metadata, retained retries and double submission.

No live AppTweak requests or credits were used. Real-service correctness still
needs a separately approved account-specific canary. This does not close the ASO
outcome, G3, or a production gate by itself.
