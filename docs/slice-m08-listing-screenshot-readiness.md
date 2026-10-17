# Require usable screenshot references before consuming a listing proposal

This slice validates **references and stored metadata**, not screenshot bytes.
It is a prerequisite of [task 46](roadmap-specs-market.md#task-46--complete-screenshot-and-owned-review-snapshots),
not completion of official screenshot or review collection. It authorizes no
store upload or publication.

## What is enforced

Every screenshot locale must have a corresponding listing localization. At
snapshot creation, proposal creation, and current-proposal consumption, each
referenced artifact must belong to the application, have the exact cited digest,
declare `image/png` or `image/jpeg`, have a positive recorded byte size, and have
`public` or `internal` sensitivity. Confidential and restricted artifacts are
not eligible for this public-store asset path. This is not a general artifact
access policy.

Proposal creation and consumption check **both** sides of the diff. Removing an
image from the target does not excuse a missing image in the base. The
application row lock serializes the check with new snapshot/proposal writes;
shared artifact row locks prevent concurrent metadata updates/deletion during
the transaction. These locks do not certify availability after the method
returns or replace provider-side state checks before a write.

`StoreListingStore.requireCurrentProposal` is the single consumption seam used
by the authenticated current-proposal endpoint, external-action preparation,
Apple inspection and Apple/Play publication adapters. No transport implements a
second screenshot policy. Missing or unsafe references raise
`StoreListingConflictError` (HTTP 409); invalid screenshot locales fail schema
validation (HTTP 400) before persistence. Existing domain-error logging applies.

Historical snapshot/proposal listing remains readable for investigation. A
historical proposal's `status: current` means its **listing revision** matches,
not that artifacts are ready. Consumers must call `requireCurrentProposal`;
neither a historical list result nor an idempotent creation receipt is an
authorization certificate.

## Reproduce the checks

Build exports, enable a disposable PostgreSQL database as described in
[serialized validation](development-validation.md), then run:

```sh
pnpm --filter '@lantern/server...' run build
pnpm exec vitest run \
  packages/contracts/test/store-listings.test.ts \
  packages/db/test/store-listing-store.integration.test.ts \
  packages/server/test/store-listings-routes.test.ts \
  --no-file-parallelism
```

Evidence: the SQL regressions first reproduced acceptance of non-image, empty,
and restricted artifacts, and acceptance after either base or target deletion.
The regression fixtures now assert refusal at the production store seam, exact
scope/digest matching, live metadata rehydration, preservation of history, and
acceptance of valid PNG/internal and JPEG/public references. Contract/HTTP tests
assert the locale rule and domain-error mapping independently.

Finding: a matching listing revision alone does not establish screenshot
readiness. The enforced path is schema validation → canonical store reference
hydration → current-proposal consumers. Relevant implementation:
[contract](../packages/contracts/src/store-listings.ts),
[store](../packages/db/src/store-listing-store.ts), and
[SQL regression tests](../packages/db/test/store-listing-store.integration.test.ts).

## Remaining work in task 46

The [Google Play capture follow-on](slice-m08-google-play-screenshot-capture.md)
adds opt-in bounded enumeration and verified byte materialization. Apple capture
and bounded owned-review/rating integration still need implementation; live
provider parity is separate from fixture coverage. Those paths must preserve
pagination and coverage honestly and persist immutable artifact provenance
before the snapshot. Object storage
retrieval/byte verification remains the existing artifact layer's responsibility;
this slice does not fetch objects, validate image signatures, claim a complete
snapshot, expose reviewer identities, or change metadata-only collector behavior.
