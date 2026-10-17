# Roadmap implementation specs: source-certified economics

These specs extend the read-only [Economics reader](../packages/db/src/application-economics-store.ts)
and [source audit](slice-w07c1-earnings-source-audit.md). The current
[selected Google snapshot view](slice-w07c2-current-earnings-snapshots.md)
reconciles collected batches, not provider finality. Every money amount is an
exact integer in source currency with an explicit period and revision. Never
infer a missing source, unreported day or unknown cost as zero. Follow the
[shared slice rules](roadmap-specs-market.md); none of these cards authorizes
money movement.

## Task 74 — Reconcile Apple proceeds and report finality

- **Inputs and authority:** Inspect the current official App Store Connect
  report family, period, report status, currency, territory and revision
  semantics for each configured Apple app. Pin one report contract as the
  proceeds source and document its source-total and completeness guarantees.
  Do the same for the selected Google earnings export before calling either
  complete. Do not derive source finality from Lantern collection success.
- **Implementation:** Extend the existing collector artifact manifest with
  provider report ID, report family, period, partition key, revision,
  generation/checksum, row count, signed source total and explicit finality
  evidence when supported. Store raw bytes immutably, then normalize rows
  into additive observations in one scoped transaction. Extend the Economics
  repeatable-read query to select a coherent current batch per provider/day,
  verify source versus normalized totals and retain replaced partitions in
  history. If the provider lacks independently checkable totals or finality,
  expose `observed_partial`/`finality_unknown`, not a certificate.
- **Adverse cases:** Empty final report versus missing report, refund, delayed
  adjustment, duplicate object generation, partition removal, differing
  currencies, Apple fiscal versus UTC boundary, truncated download, conflicting
  same-time revision and foreign app all have explicit refusal/current-history
  behavior.
- **Exit:** Real CSV/API fixture-to-PostgreSQL report tests cover zero,
  correction, checksum, totals, source identity and isolation; authenticated
  Economics UI shows coverage/finality and withholds unsupported totals.
  Credentialed provider certification is separate from local implementation.

## Task 75 — Add authoritative subscription revenue input

- **Source selection:** Per application, record whether store proceeds already
  cover subscription transactions or a separately authorized subscription
  system is the revenue source. If RevenueCat is selected, pin the current
  [Developer API](https://www.revenuecat.com/docs/api-v2) or export/report
  contract and verify that it provides aggregate, reconcilable transaction
  totals. A per-customer endpoint is not a safe aggregate finance feed.
  Adapty or an existing billing source requires an equivalent reviewed
  adapter. Never sum the same store and subscription proceeds twice.
- **Normalized record:** Persist immutable app/provider/project binding,
  accounting period, source document/revision, original currency, gross,
  refunds, fees/taxes and net basis with exact signed units and provenance.
  Keep subscriber IDs, receipts and personal data out of Mnemon, prompts and
  operator aggregates. Add a reconciliation key to prevent overlap with the
  selected store revenue stream. Corrections supersede rather than rewrite.
- **Adverse cases:** Duplicate webhook/export, delayed refund, chargeback,
  trial conversion, cross-store subscriber, sandbox transaction, currency
  mismatch, missing period, source-total disagreement, credential rotation
  and foreign project refuse or downgrade coverage without changing money.
- **Exit:** Adapter fixtures, actual collector/store SQL, and Economics UI
  tests prove exact non-duplicated totals and explicit unknown coverage. A
  credentialed read canary validates the chosen account/report authority.

## Task 76 — Reconcile infrastructure and remaining costs

- **Contract:** Add read-only expense sources for the application-specific
  messaging, compute/storage and other approved infrastructure bills. Keep
  vendor invoice facts separate from Lantern model/billed-tool settlements
  and paid-media spend. Version each source's billing account, exact period,
  currency, revision, tax/credit basis and allocation rule. No automatic
  cross-app proration without an explicitly approved allocation policy.
- **Flow:** A scoped adapter obtains source documents or export totals;
  immutable artifacts preserve bytes/digest; a normalization service records
  signed line items and a source-total manifest. The Economics reader presents
  direct costs, explicitly allocated shared costs and unallocated company
  costs separately. Reconcile late credits/additions by source revision and
  never mutate an earlier report.
- **Adverse cases:** Two accounts for one vendor, invoice correction,
  missing service tag, shared host, mixed currency, unsupported FX, overlap
  with model or ad cost, zero invoice versus no invoice, foreign application
  and truncated export must withhold an all-in cost claim.
- **Exit:** Independent exact-money fixture totals, SQL scope/revision tests
  and a read-only operator comparison agree with source documents and expose
  every unallocated amount. Provider credentials and billing visibility are
  separately approved.

## Task 77 — Certify application unit economics

- **Prerequisites:** Tasks 74–76 establish source coverage. The report must
  identify the selected revenue authority and every expense stream for the
  same app, currency, period and cohort. If any stream is unsupported, report
  a partial contribution view with a named missing-source reason instead of
  profit or LTV/CAC.
- **Calculation:** Use a versioned deterministic calculator over exact source
  micros, explicit gross/net basis, refunds, ad spend, messaging, model and
  infrastructure costs. Preserve acquisition denominator, cohort/window,
  attribution grade, identity coverage and observation lag. Keep a separate
  reported-source total, normalized total and resulting contribution amount;
  do not let an LLM calculate or reconcile money. Historical decisions retain
  their source revision while current views may supersede them.
- **Adverse cases:** Negative proceeds, missing installs/customer counts,
  overlapping revenue streams, mixed currencies, partial days, revised
  invoices, multiple ad accounts, unsupported FX and sparse cohorts suppress
  metrics requiring those inputs. Never infer that a zero-valued report means
  complete source coverage.
- **Exit:** Golden arithmetic fixtures and real PostgreSQL/HTTP/Payload tests
  prove source traceability, refusal/partial labels and app isolation. An
  operator can reconcile every displayed figure to its manifest and see why
  an unavailable metric was withheld; no monetary mutation exists.
