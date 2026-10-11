# M13-S03a — Read-only portfolio planning preview

The portfolio command center offers a hypothetical allocation of an operator's
planning pot across displayed applications. This is the first bounded M13-S03
planning primitive, **not** its full goal/expected-value allocator.

## Use it

Sign in to Payload and open `/`. Enter a USD planning pot (up to six fractional
digits), set integer priorities from 0 to 10000, and choose **Preview split**.
Zero excludes an application. Equal priorities split evenly until a displayed
headroom cap is reached; remaining amounts are redistributed. Unusable excess
stays explicitly unallocated. A newly configured app uses the same snapshot
path and defaults to priority 1; no Spore/Mycologist branches exist.

No server request, reservation, budget update, approval or dispatch occurs.
The preview uses the authenticated portfolio page's existing snapshot. Its
headroom is the displayed monthly ceiling minus settled and reserved amounts,
clamped to zero. It is **not** a quote of ledger availability: portfolio,
agent, tool, experiment, provider-account limits and policies are not evaluated.
Application lifecycle/kill switches do not grant authority through this preview.
Refresh the page for new data; execution still requires ordinary ledger admission.

## Deterministic seam

Shared strict [contracts](../packages/contracts/src/portfolio-budget-planning.ts)
validate explicit application IDs, unique case-normalized scope, bounded money,
integer priorities, exact amount reconciliation and false permission flags.
The [pure evaluator](../packages/core/src/portfolio-budget-planning.ts) uses
BigInt, capped weighted redistribution and largest-remainder rounding. Ties
use canonical application-ID order, independent of input order or locale.
It changes no input, retrieves no private product facts and has no network/DB port.

The [client control](../apps/cms/src/components/PortfolioBudgetPlanner.tsx) is
embedded in the existing authenticated `OperatorHome`. Explicit client-safe
workspace subpaths keep Node-only domain modules out of the browser graph.
Changing an input clears its preview; a different source timestamp hides an old
result. Empty or over-100-application portfolios refuse instead of truncating.
Priorities/pots are transient; reload discards them. No durable proposal or audit
receipt is implied by a displayed hypothetical result.

## Adverse-case matrix and verification

- Fractions, negatives, NaN, scientific notation, excessive money and oversized
  priority/scope inputs refuse; malformed refinement input cannot crash BigInt parsing.
- Cap exhaustion, zero priorities/pot and empty candidate sets reconcile exactly.
- Values above Number.MAX_SAFE_INTEGER retain their micro-dollar amounts.
- Independent expected splits and a seeded 1000-case grid verify conservation,
  caps, permutation invariance, exclusions and deterministic rounding.
- Contracts reject invented permissions, duplicate scope and unreconciled output.
- Real component interaction verifies capped splitting, micro-dollar excess,
  stale snapshots, input edits and a dynamically supplied third application.
- Existing production-page tests retain authentication-before-read checks.
- Fetch is independently observed to remain unused; no apply control exists.

Run focused regressions after building contracts/core exports:

```sh
./node_modules/.bin/tsc -p packages/contracts/tsconfig.json
./node_modules/.bin/tsc -p packages/core/tsconfig.json
./node_modules/.bin/vitest run packages/contracts/test/portfolio-budget-planning.test.ts packages/core/test/portfolio-budget-planning.test.ts apps/cms/test/portfolio-budget-planner.test.tsx apps/cms/test/operator-home.test.tsx
```

Final acceptance also requires configured OCR, complete quality/coverage,
production build and the serialized PostgreSQL gate. Existing dashboard PG
tests cover the reused read model; no new query, persistence seam or provider
is introduced. This is not real-service, causal allocation or live spending proof.

## Accepted local evidence

Source commit: `ff691a342ace02c15b13099ae198b687d1e0b67b`.
Original feature coverage completed for all eight selected OCR items; verified
findings were handled through committed correction ranges. The final correction
review is clean. Production build, 512 PostgreSQL tests, 4,006 main tests and
23 VCR tests passed; 92 expected main-suite skips remain explicit.
The stable report records `acceptance: true`:
`.lantern-dev/validation-suite-d9e69af2-3850-4195-af35-678d6db6baea/report.json`.
These artifacts are local and ignored, not a production certificate. This closes
W01 only; it neither closes a live release gate nor completes the full allocator.
