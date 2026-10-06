# M13-S01q — rolling-spend completeness diagnostics

Ledger diagnostics explain unavailable accounting; they never authorize dispatch,
release, backfill or provider replay. Unknown manual/historical costs stay unknown.

## Identify reservations blocking spend checks

In the Autonomy workspace, run an existing draft-policy simulation for a
`billed_tool_call` policy with a rolling ceiling. **Current policy: ledger
completeness** and **Draft policy: ledger completeness** show diagnostics for
their own revision, digest, period and server-owned clock. The existing preview
API/command also includes the diagnostic in `constraints.ledgerCompleteness`.
No new endpoint or command is introduced.

| Status         | Meaning                                                                               |
| -------------- | ------------------------------------------------------------------------------------- |
| `complete`     | The existing ledger rules found usable totals for this read; not execution permission |
| `blocked`      | Unclassified exposure or invalid settlement prevents trustworthy spend accounting     |
| `out_of_range` | Totals do not fit the canonical money contract; spend remains unavailable             |

A blocked read supplies a total blocker count plus at most 25 reservation IDs,
ledger statuses and reason codes, sorted by ID. **Unclassified exposure** means
the reservation is held or settled within the policy window without canonical
billed-tool or model classification. **Invalid settlement** means a settled
record lacks actual cost or settlement time; as before, this blocks even outside
the selected window. A reservation may have both reasons. `truncated` explicitly
marks an incomplete sample; a sample is not the complete budget ledger or a
chronological queue. No tool names, credentials, requests or provider bodies are
needed to explain these blockers.

Copy the reservation ID for investigation with existing accounting and recovery
tools. Do not guess cost purpose from a name, label a legacy model-looking row as
model spend, release funds from this view, or retry provider execution because a
record is missing. Existing human recovery restrictions and provider-specific
reconciliation remain unchanged. Remediation may require authoritative producer
evidence; this slice does not offer a manual classification/backfill command.

Unsupported action kinds and policies without rolling ceilings do not receive
this diagnostic. Missing diagnostics are not a claim of complete accounting.
Invalid/foreign/stale diagnostic output is rejected at the service boundary or
displayed as unavailable by the UI; database errors propagate, not fabricated
zero spend or an empty blocker list.

## Canonical seam and safety

Current source confirms two automatic reservation producers: Eve model budgets
and billed-tool calls. Both already record immutable writer-owned attribution.
Manual/operator and historical rows cannot be safely excluded merely because
their producer or tool string looks unrelated. This slice exposes the remaining
completeness gap rather than inventing a classifier that weakens it.

`readBilledToolRollingSpend` returns an assessment containing the original
optional spend snapshot and an advisory diagnostic. One SQL exposure CTE applies
the unchanged half-open settlement window, conservative outstanding exposure,
canonical model/tool joins, optional internal dispatch reservation exclusion,
and global malformed-settlement refusal. A bounded SQL sample uses those exact
blocker predicates, rather than a second independently implemented audit query.
Only usable, unblocked totals produce a spend snapshot. Diagnostic status cannot
substitute for that snapshot or change the evaluator's disposition/reasons.

`readCapabilityAutonomyContext` runs this assessment inside the existing policy
transaction and passes diagnostics alongside snapshots. Preview and simulation
attach only strict, policy-bound diagnostics matching application, capability,
action, revision/digest, period, window and server clock. Duplicate, malformed,
stale or mismatched diagnostics fail explicitly. Public previews cannot silently
exclude an already-reserved call. Dispatch can retain its existing canonical
internal exclusion, but does not consume diagnostic text as authority.

Payload renders the same facts, bound to the returned application and evaluation
identity. Simulation input schemas remain unchanged: operator/model-supplied
accounting stays forbidden. No cost is reclassified, estimated, settled, released,
approved or dispatched here. Existing stop controls, policy locks, accounting
transactions and confirmation rules remain in force. No migration, pool,
dependency, provider client or separate control plane is added.

## Verification and next work

Contract tests exercise strict fields, exact windows, unique bounded samples,
status/count/truncation consistency and false dispatch authority. Reader tests
cover complete, blocked and overflow assessments, missing/malformed aggregates,
unsupported actions and persistence errors. Service tests prove that even a
`complete` diagnostic cannot replace missing spend accounting and verify
scope/time/digest/exclusion/duplicate refusals. UI tests distinguish unavailable,
complete and overflow output and prevent foreign evidence from being displayed.
Existing policy and simulation interaction tests remain in the focused gate.

Real PostgreSQL tests exercise actual Eve/model/billed reservations, policy
previews/simulations and dispatch/accounting. They assert the exact unknown
reservation, separate draft/current revision provenance, persistent refusal and
a 27-blocker count with a 25-ID sample checked against independent SQL. These
local tests are not browser, live-provider, VPS or production proof. Final
quality/build and committed-range OCR results are recorded below.

Local validation on 2026-10-06: 64 focused contract/reader/service/UI/simulation
tests, 30 serialized real-PostgreSQL accounting/admission tests, targeted CMS lint,
production server/all-eight-Eve-role/Payload builds and standalone packaging
passed. Full quality passed 3,529 tests plus 23 recorded-session tests. A later
rerun encountered a worker-start timeout in the unchanged release-artifact
contract suite; its four tests passed independently, and a fresh full quality
run passed all 3,529 tests again without changing timeouts or thresholds.
That rerun's coverage was 87.99% lines, 86.75% statements, 85.29% functions and
80.74% branches. The disposable PostgreSQL fixture was stopped and removed.

Committed-range OCR (`c8364a3..92f1f23`) completed all seven selected files with
seven findings and two round-timeout warnings, no failed items. Verified findings
were addressed: UI expectations include the actual policy period/window; one
builder prevents current/draft expectation drift; status copy and database
status selection are explicit; boolean refinements use named conditions; imports
follow local conventions. The no-row aggregate guard remains intentionally
defensive against malformed driver output, with its purpose documented. A
structurally valid wrong-period diagnostic is now rejected by a UI test.
Post-fix focused tests and targeted lint passed. Correction OCR
(`92f1f23..abc995a`) completed all four selected files without warnings and found
one additional issue: a frozen simulation result could be compared with the
live active policy's changed period and misleadingly appear invalid. The UI now
uses its existing full freshness guard before interpreting diagnostics; stale
workspace results explicitly require a new simulation. A rendered interaction
test changes the active policy period and verifies the stale message, absence
of an invalid-data claim, and exactly one command submission. All 25 simulation
and diagnostic UI tests, CMS lint and typechecking passed.

The subsequent correction review (`abc995a..54125cb`, session
`559d4519-a74f-4f1c-96be-9bee236ecd4c`) completed its one selected source file
with zero findings, zero failed items and no warnings. Every review used OCR's
configured provider/model unchanged. Excluded tests and documentation were
inspected locally. Final Payload production build and standalone packaging
passed after the stale-result correction. The final full quality run passed
3,530 tests (89 skipped) across 360 passing suites, followed by all 23
recorded-session tests in 15 suites. Coverage was 88.00% lines, 86.76%
statements, 85.29% functions and 80.74% branches. Formatting, lint,
typechecking, unused-code checks and shell syntax checks also passed; no
timeout, threshold or accounting-authority safeguards were relaxed.

Next bounded M13 work: define an evidence-bound cost link for one additional
real action producer before broadening rolling-spend dispatch profiles. Unknown
manual costs must remain fail-closed until a trustworthy canonical identity
exists; retrospective guesses or operator assertions alone are not enough.
