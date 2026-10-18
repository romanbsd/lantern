# M08-S01g-a — Listing-bound keyword gap candidates

## Outcome and scope

An operator can explicitly bind an existing public-market collection to a current
Apple listing snapshot and locale. The deterministic ranking-gap rule then emits
a listing-keyword candidate citing both source sets and the exact listing baseline.
This is a falsifiable proposal, not causal proof, conversion advice, a listing
mutation or authorization. Parent49 stays open for review/conversion/other rules.
No new provider/dependency/schema/store, external writes, automatic edit, semantic
classification, country-to-locale inference or conversion score.

## Existing seams and contract

Reuse AppMarketCollectionInputSchema, createAppMarketCollectionHandler and its
registered production dependency wiring, deriveAppMarketOpportunities, existing
PostgresStoreListingStore and PostgresEvidenceStore. Add optional strict
`listingContext: {snapshotId: StoreListingSnapshotIdSchema, locale:
ContentLocaleSchema}` to the collection input only. Do not change scan-plan/UI
or default unbound requests. Existing capability invocation is the production
caller of the new consumed input; no new API is necessary.

Add an optional dependency bundle `listingContext` containing stores restricted to
requireSnapshot/latestSnapshot and getManyForModel. Registered runtime always wires
this bundle with existing PostgreSQL stores. A request with context but missing
bundle refuses permanently; no context means zero extra listing/evidence reads
and unchanged existing IDs/content/opportunities/output.

Before calling external collect, requireSnapshot scoped to run.applicationId;
validate with canonical schema, applicationId, apple_app_store platform, external
app ID equal configured appleAppId, exact locale present. Add a small `latestSnapshot(applicationId, platform, externalAppId)` method to
StoreListingStore/PostgresStoreListingStore: reuse existing canonical columns,
evidence join/map and explicit scope, ORDER BY snapshot.version DESC LIMIT1,
return parsed snapshot or null. This is a read, not new policy or schema. Existing
listSnapshots is capped500 and ordered collected_at; never use that page to prove
latest. The exact latest read must match selected ID/revision/version; a higher
version with backdated collectedAt must still reject the older selected baseline. Snapshot collectedAt must
be no later than now and no older than input.freshnessDays. Missing/foreign/
wrong platform/app/locale/stale/future context refuses before dispatch or writes.
All snapshot evidence IDs (maximum MODEL_EVIDENCE_BATCH_LIMIT=200 for this slice;
refuse larger sets, never truncate) must resolve via one getManyForModel call.
Verify exact unique ID set, run company/application, nonexpired public/internal,
observedAt <= now. Missing, expired, privacy-filtered evidence refuses. Never
silently fall back to unbound mode. Reuse immutable snapshot revisionSha256.

For context requests, validate result against AppMarketResultSchema and exact
requested country, current observedAt within the same freshness window and not
future; require the result kind to match the requested ranked operation
(market_map -> app_store_market_map, keyword_matrix -> app_store_keyword_matrix,
share_of_search -> app_store_share_of_search) and canonical result.query equal
the exact requested operation, as the existing adapter emits. Unsupported requested
operations with context refuse before collect. Bound keyword_matrix requires the
configured Apple app ID among requested appIds before collection: an unqueried
subject must never be synthesized into a visibility gap. Adapter query is copied
from the request but data.keyword/row.keyword come from provider payloads. Validate
normalized market_map/share_of_search data.keyword against the requested keyword;
for keyword_matrix reject unrequested or duplicate normalized row keywords.
Use the same narrow lexical normalization as the rule, not semantic matching. Valid empty ranked data is an
insufficient-evidence observation with no candidate, not a malformed result merely
because no rank was observed. Recheck
selected latest revision and evidence after collect, before any evidence/rank/
observation/opportunity writes. A concurrent newer snapshot observed at that
check refuses without persistence; this is a read-time baseline, no transaction
or guarantee it remains current afterward. Later listing proposal must still
recheck its revision through the existing service.

## Deterministic rule and evidence

For bound mode only, reuse the existing top10 competitor/subject visibility-gap
predicate; additionally require keyword absence from the selected locale's name,
subtitle and individual keywords. Normalize NFKC, trim, collapse whitespace and
lowercase consistently (en-US); match the whole normalized keyword phrase as a
substring WITHIN each separate field; never join field boundaries. This narrow
lexical check is not language/semantic relevance. Punctuation remains literal.
A keyword already present in any field emits no bound candidate.

Bound candidates use ruleId `aso.listing_keyword_visibility_gap`, version1.0.0,
and a deterministic cooldown key including country, configured app ID, explicit
locale and normalized keyword; existing28-day cooldown and persistence dedup
remain authoritative. Bound mode emits this rule instead of the old visibility
rule (no duplicate candidate for the same observation). Existing unbound rule
remains byte/behavior compatible. Use a scoped immutable observation citing the
union of market evidence ID and verified listing evidence IDs. Its deterministic
ID includes listing snapshot ID/revision/locale so conflicting contexts cannot
reuse one observation ID. Record snapshot ID, revision and explicit locale in
its statement and opportunity whyNow/productConnection. Preserve source_claim
language, source top-N coverage, noncausal caveat, and explicitly state the chosen
locale is an operator assumption for that country (no asserted locale mapping).
Hypothesis measures top10 search-rank improvement in28 days with the existing two
post-change checkpoint falsification; no conversion/denominator/attribution claim.
Confidence must not exceed existing0.65. Source freshness expiry and observation
must not outlive the earliest listing evidence expiry or ordinary market expiry.
All data stays escaped/untrusted; no external instructions are executed.

## Ownership, tests and exit

Own packages/contracts/src/app-market.ts, packages/agent-runtime/src/app-market-
collection.ts, an optional bounded app-market-listing-context.ts helper, their
focused test files, app-market collection integration test and this spec. Only
mechanical injected dependency fixture updates elsewhere if required; ask Sol
before other production changes. Additionally own only the small latestSnapshot read in packages/db/src/store-listing-store.ts
and its focused unit/integration tests. No dashboard files (worker126), workflow
helpers, other DB store changes, manifests/lockfiles or primary checkout edits.

Adverse matrix: default mode no extra reads/unchanged golden opportunity; positive
bound case exact two-source canonical lineage and revision/locale; keyword present
in each field/normalization/field-boundary controls; stale/future/foreign app/
company/evidence, inaccessible evidence, wrong platform/external ID/locale,
missing bundle, >200 evidence, higher version (including backdated collectedAt
and more than500 historical snapshots), result country/kind/query/payload-keyword/time mismatch, omitted matrix subject
(zero dispatch), unrequested/duplicate normalized matrix row keywords, valid empty ranked data (one persisted
observation and zero candidates),
remote drift between pre/post-read all refuse with intended preconditions met.
Assert collect/write side effects (zero dispatch for preflight, one dispatch and
zero persistence for postflight failure). No top10 competitor or subject already
top10 produces no candidate. Replay/idempotency/cooldown remains unchanged.
Real PostgreSQL exercise production stores+handler persisted evidence, observation,
opportunity and foreign-scope refusal. No live provider request.

Frozen offline install into own checkout; build `pnpm --filter
@lantern/agent-runtime... run build` before tests. Ask Sol for pinned Mnemon
local dist bootstrap if missing, never change dependencies. Focused tests first,
scoped lint/format/diffcheck. Coordinate DB with Sol; do not use55442 until granted
or foreign55446. Sol owns committed-range OCR/fixes, canonical serialized build/
SQL/quality acceptance, serial integration. No child/parent closure on unit tests.
