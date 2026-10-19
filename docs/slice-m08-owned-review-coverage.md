# Owned-review coverage in the listing workspace

## Operator outcome

Show the existing official Google Play customer-voice evidence beside listing
snapshots: an author-free observed rating sample, evidence identifiers, source
freshness and pagination limitations. Link to the existing measurement controls
to collect reviews. Apple review collection remains explicitly unsupported here.

This is a current read projection, **not** a lifetime store rating, complete
historical review corpus, immutable listing snapshot, experiment result or
permission to publish. Parent #46 still needs Apple capture, immutable review
snapshot/proposal integration and credentialed store parity.

## Bounded implementation

- Add a shared versioned coverage DTO and deterministic projection. Bound the
  view to 500 current retained reviews updated in the previous 30 days; expose
  that limit and retain evidence IDs. The database enforces one connector per
  provider/application (`integration_connections_scope_provider_unique`), so use
  one nullable source and the canonical current-item pointer. Do not introduce a
  multi-source catalog or migration for an unsupported configuration.
- Add a read method on the existing customer-voice store, consumed by the
  canonical application listing read. Use current configured package and scoped
  official connections with the collection capability, publisher grant, healthy
  enabled binding and a secret reference. Never return that reference.
- Verify each item/cursor's original collection run still matches the current
  account identity. A rebound connection ID alone cannot establish provenance.
  Read under one read-only repeatable-read transaction; never read reviewer text
  or authors for this projection.
- Bind the existing collector checkpoint to its account identity. A regression
  reproduced the old package's token being sent to a rebound package URL. Use an
  account-fingerprinted checkpoint namespace, starting at version 1 without an
  old token, watermark, success or freshness. Preserve prior/legacy checkpoints
  unchanged. Keep item stream identities stable so privacy tombstones survive.
- Include only current active non-expired internal/public evidence linked to
  active customer-voice items. Privacy requests, corrections, foreign scope and
  generic evidence must not bypass canonical materialization. Failed, stale,
  never-collected and paginated sources remain distinguishable. A completed
  provider page traversal does not imply a complete historical corpus.
- Wire the existing authenticated listing page through its canonical read model
  to a small read-only panel. No new API, collector, mutation, table, outbox,
  dependency, memory copy or raw review-text copy.

## Failure matrix and acceptance

| Case                                                    | Expected behavior                                          |
| ------------------------------------------------------- | ---------------------------------------------------------- |
| Missing project/package/binding                         | Explicit unavailable/no-data state, not a zero rating      |
| Foreign app, wrong provider/account, rebound connection | No contribution or exposure                                |
| Duplicate connector, corrected review                   | Unique binding enforced; only current version counted      |
| Redaction/deletion, expired/superseded evidence         | Immediately absent from current read                       |
| Pagination/cap reached, stale/failed cursor             | Incomplete/degraded state remains visible                  |
| Missing/malformed rating                                | No invented score; excluded/unknown count is explicit      |
| Healthy retained sample                                 | Independently asserted distribution, mean and evidence IDs |
| Page authentication fails                               | No read and no source information rendered                 |

Test the real collector/materialization/read path with fixture provider pages and
PostgreSQL, plus privacy actions, rebinding and independent UI expectations.
Run focused checks, configured committed-range OCR, serialized full acceptance
and post-merge checks before closing the task. No live-provider proof is claimed.

## Exact reported-locale lexical coverage

Current summaries retain the same v1 English-prefix lexical screen and global
counts, and additionally group eligible review evidence by the exact locale
string reported with each review. Labels remain metadata rather than normalized
BCP 47 tags or language proof. Case and spelling are preserved, so `en-US`,
`en-us`, `en`, and `en-GB` remain separate groups. Groups sort by raw locale
byte order; evidence identifiers within each group retain canonical sample order.

Each group carries its eligible and lexical-match denominators and corresponding
evidence identifiers. The shared contract checks unique locales, counts, order,
disjoint eligible identifiers, membership in retained coverage evidence, global
denominator totals, and equality between global and grouped matched-ID sets.
Older retained DTOs may omit this optional field; current summaries always emit
an array, including an empty array when no review is eligible.

The read-only CMS panel shows the first 20 groups and exposes remaining groups
in a collapsed details section, bounded by the existing 500-review sample cap.
Matching identifiers in each group use the existing 20-item evidence preview.
The panel continues to state that lexical matches do not classify sentiment or
negation, count incidents, establish cause, or describe the full store.

The current scoped materialized-evidence query already supplies locale and text,
so this grouping uses the same authorized current evidence without a new query,
provider action, or persistence change.
