# W07c2 — Select current earnings snapshots

## Operator outcome

Choose one Google earnings connection in application Economics and read the
latest collected batch for each requested UTC day. A correction removing a
refund replaces that partition; it does not delete the original evidence.
This certifies reconciliation of collected data, not provider finality, complete
business revenue or profit. Apple manifests and collection are out of scope.

## Contract and authority

`EconomicsQuery.earningsConnectionId` is an optional UUID, normalized to lowercase;
empty means historical observational mode. A selection is valid only with Google
Play Cloud Storage. Unknown or foreign connection selection returns not found.
The bounded application/company-scoped connection catalog includes disabled
historical connections, but no credentials, scopes or account identities.
The current database permits one connection per provider/application. This slice
does not relax that constraint; isolation also covers unrelated historical streams.

The existing PostgreSQL Economics reader owns one shared-pool read-only,
repeatable-read transaction. It filters both manifests and observations to the
exact `store.purchases.<connectionId>` stream. No new tables, queues, pools,
provider calls, collection, writes or accounting paths are introduced.

For explicit selection, choose the latest manifest covering each day at exact
PostgreSQL microsecond precision. Equal-time non-equivalent batches block.
Equivalent ties use one deterministic artifact, with all source identities
retained in audit diagnostics. Hydrate only observations from that batch/day,
then apply existing normalization, freshness, dimensions and exact-money checks.
Reconcile raw total and normalized partition count before showing a comparison.

Keep excluded observation/artifact IDs in the response and immutable history in
PostgreSQL. Bound history at 10,000 observations and 500 manifests (plus sentinel
rows). Exceeding either bound blocks totals rather than treating a query prefix
as complete. The source catalog has an independent 500-choice bound and puts an
explicit selection first, so known historical selections remain usable.

## Failure matrix

| Input                                                                 | Required result                                                  |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Old charge + refund, corrected charge only                            | Current charge amount; old IDs excluded and retained             |
| Latest empty batch, absent currency or day                            | Unknown/missing; never zero or fallback                          |
| Explicit zero or refund                                               | Exact signed amount, if source reconciliation matches            |
| Multiple application connections                                      | Only selected stream; no automatic combining                     |
| Foreign/unknown ID, Apple with selection                              | Not found / invalid query; no fallback                           |
| Disabled historical source                                            | Readable, clearly labelled disabled                              |
| Conflicting ties, invalid manifest/digest, absent manifest history    | Withhold comparisons                                             |
| Stale, fractional-day, overlapping or malformed selected observations | Withhold comparisons                                             |
| Microsecond recollection, UTC boundaries                              | Exact latest batch, inclusive from/exclusive to                  |
| Source/history limit exceeded                                         | Withhold totals and report bounds                                |
| Pure read                                                             | No ingestion, audit, event, reservation or provider side effects |

## Acceptance and evidence

Add independent exact-money pure tests; extend the real CSV → collector →
atomic ingestion → PostgreSQL report harness; test actual authenticated HTTP
filters and SSR source selection/evidence. Preserve no-selector historical
behavior without claiming coherent current coverage. Inspect tests/docs locally,
complete configured OCR on committed ranges, then stable serialized production
build, required PostgreSQL suites and quality gates before integration.
The canonical Kanban task holds mutable status and validation artifact paths.

## Review decisions

Exclusion diagnostics include legacy observation artifacts without manifests.
Selected source and observation artifacts are never labelled excluded merely
because an audit is unsupported or short-circuits. Truncated history withholds
both exclusion lists and explicitly reports `historyTruncated`; empty lists in
that state are not an assertion that no history exists. ID previews state their
returned bounds and the API retains the returned full lists.

Stream construction uses one validated, lowercase connection-ID helper. The
reader excludes unrelated streams before hydration; the pure selector retains a
fail-closed exact-stream check so inconsistent internal inputs cannot silently
cross a connection boundary. That defense is intentional, not a second source
selection policy. The shared day selector supplies both candidate sets and
current batches, keeping audit and projection boundaries aligned.
Conflicting latest batches remain current audit candidates, not confirmed
superseded history. Their IDs remain in `sourceAudit.days[].artifactIds`; they
are not silently lost or incorrectly labelled historical exclusions.
