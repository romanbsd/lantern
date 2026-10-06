# M13-S01j: canonical Eve model-cost classification

New Eve model reservations now carry an immutable, application-scoped model
identity. Billed-tool rolling previews exclude these **proven model costs**
instead of refusing every application that has used an agent. Monthly budget
accounting still includes model reservations and actual settlement costs.

This does not enable autonomous dispatch or classify historical/manual costs.
Run all migrations before deploying the updated worker or preview service.

## Implementation and authority

`createPostgresEveBudgetPort` supplies server-owned `modelAttribution` with the
configured model and `executor: eve`. `PostgresBudgetStore.reserve` binds it into
the logical request digest and writes `budget_model_attributions` in the same
transaction as its ledger reservation. Identical concurrent retries reuse one
reservation; changing model identity conflicts without additional spending.

The database validates the canonical run's application, the writer identity and
the exact model/tool identity. The reservation must belong to the insertion
transaction and have that transaction's default creation timestamp; existing
ledger rows cannot be relabeled through the normal attribution insertion path.
Model attribution cannot be updated, individually deleted, or truncated. Linked
reservation identity is immutable, and a model reservation cannot finance a
billed-tool call or acquire billed-tool attribution. Canonical application
deletion still cascades its own records.

The operator budget request contract omits both internal attribution fields.
Strict validation rejects injection and reservations carrying both identities.
The rolling reader joins the classification by exact application/reservation ID;
it does not infer identity from `eve:` prefixes, agent names or run capabilities.

## Upgrade behavior and remaining limitations

- Existing unattributed Eve costs remain unknown, not zero. A matching tool name
  is insufficient evidence to classify them.
- An old logical reservation key submitted by the updated Eve port conflicts
  with its old unclassified digest. The existing ledger exposure is preserved;
  this slice does not restart or replay provider work to recover it.
- Manual reservations and other unclassified producers still make applicable
  billed-tool rolling accounting unavailable. Other external action kinds need
  their own canonical cost links.
- Classification establishes the purpose of the reservation; it is not proof of
  a provider call or a substitute for model-usage settlement/recovery.
- All existing approvals, stop gates, budgets and uncertain-mutation protections
  remain unchanged. Preview snapshots remain advisory and are not dispatch permits.

## Reproduce the checks

```sh
pnpm exec vitest run packages/contracts/test/budget-attribution.test.ts \
  packages/agent-runtime/test/eve-host.test.ts \
  packages/db/test/billed-tool-rolling-spend.test.ts

LANTERN_INTEGRATION_TESTS=1 pnpm exec vitest run \
  packages/agent-runtime/test/billed-tool-cost-attribution.integration.test.ts \
  packages/db/test/migrations.test.ts --pool=forks --maxWorkers=1
```

The PostgreSQL command uses the normal disposable test `DATABASE_URL`. The
production Eve budget port and actual stores prove concurrent reservation reuse,
preserved model settlement costs, successful billed-tool previews beside model
exposure, mismatch rollback, immutable records, refusal of retroactive labels and
fund reuse, and application deletion. These are local database checks; no model
provider or production VPS is called.

Local validation: 40 focused contract/Eve/reader tests, 14 HTTP route tests,
56 serialized PostgreSQL/migration/service checks, and the full quality gate
(3,445 tests plus 23 recorded-session tests) passed. Coverage remained above
all thresholds. The production build and final runtime rebuild passed.

## Follow-on status

M13-S01k now persists policy evaluations against canonical call/request digests
and rechecks policy, controls and accounting atomically at billed public-read
dispatch. It binds exclusion of current-call exposure to the verified existing
reservation. See [dispatch admission](slice-m13-s01k-billed-tool-dispatch-admission.md).
Separately add canonical links for remaining ledger producers and
action kinds; never solve missing attribution with a name-based heuristic.
