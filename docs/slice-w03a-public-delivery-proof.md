# W03a — Verify persisted public delivery

## Scope and authority

`pnpm proof:g2` now hydrates immutable publication evidence rather than accepting
its mere existence. The existing PostgreSQL proof store is the single read-only
seam; no new service, database, network probe or write authorization is introduced.
The publisher already records credential-free public GET observations separately
from its authenticated mutation response. These are adapter observations, **not an
independent operator or external-browser verification**.

## Acceptance matrix

The existing exact approval, successful action state, application scoping,
same-draft/document, compensation link and event ordering remain required.
Additionally:

- Both events and approved requests must identify the same canonical URL.
- Both evidence contents must identify Payload, the correct operation, status,
  provider document and canonical URL, with a canonical delivery observation.
- Publish delivery must be successful HTML, indexable, without `noindex`, and
  without a conflicting HTML canonical URL. An absent HTML canonical is allowed,
  matching the existing publisher contract.
- Compensation must observe 404 or 410 and must not claim indexability. A 401,
  403, 429 or 5xx is not proof of removal.
- Observations must be within the drill window, no later than their persisted
  event, and compensation delivery must follow the publication event.

Tests cover malformed/missing observations, identity mismatches, stale/late
timestamps, wrong MIME types, robots/canonical conflicts and false removal.
The PostgreSQL suite exercises positive 404/410, outage refusal, approved-URL
mismatch and foreign application refusal using migrated tables.

## Run and remaining exit

Build current exports before focused tests:

```sh
pnpm --filter '@lantern/db...' build
pnpm exec vitest run packages/db/test/g2-production-proof-store.test.ts
LANTERN_INTEGRATION_TESTS=1 DATABASE_URL=postgres://lantern:lantern-fixture@127.0.0.1:55444/lantern_test \
  pnpm exec vitest run packages/db/test/g2-production-proof-store.integration.test.ts
```

Use only an explicitly disposable database. Full slice acceptance separately
requires configured OCR and serialized build/PostgreSQL/quality gates.

W03 and G2 remain open: an operator must approve the exact draft, execute a scoped
credentialed publish, independently inspect its public result, and approve and
verify compensation on the same live loop. These tests do not authorize or prove
that drill. Delivery readiness remains 1/8 targets closed; production gates 0/6.
