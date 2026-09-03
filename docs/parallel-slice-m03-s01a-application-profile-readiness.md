# Parallel slice spec: M03-S01a application profile and readiness

Implement the configuration and deterministic readiness half of application
onboarding. This slice is intentionally independent of M02 production
telemetry and can be developed in parallel from commit `94b4ec1`.

> **Parallel-work boundary:** use a separate branch/worktree based on
> `94b4ec1`. Do not modify observability, logging, alerts, Docker, deployment,
> secrets, queues, worker bootstraps, Payload components, or database
> migrations. The primary agent is changing those areas for M02-S02.

## Outcome

An operator can submit a complete, application-neutral profile through the
existing create/update application contracts. Lantern stores that profile in
the existing `application_configurations.configuration` JSONB column and can
deterministically report which configuration requirements prevent activation
or a named capability such as PageSpeed collection.

This is M03-S01a, not all of M03-S01. It deliberately excludes application
status transitions, the Payload checklist UI, provider connections, removal of
host-routing environment fallbacks, and automatic activation. Those belong to
M03-S01b/M03-S02 after this domain contract is merged.

## Allowed ownership

The implementing agent owns only these production areas and their tests:

| Path                                                            | Allowed change                                    |
| --------------------------------------------------------------- | ------------------------------------------------- |
| `packages/contracts/src/operator.ts`                            | Extend the application configuration contract     |
| `packages/core/src/application-readiness.ts`                    | Add the pure readiness evaluator                  |
| `packages/core/src/index.ts`                                    | Export the evaluator                              |
| `packages/contracts/test/**`                                    | Contract fixtures and rejection tests             |
| `packages/core/test/application-readiness.test.ts`              | Readiness behavior tests                          |
| `docs/parallel-slice-m03-s01a-application-profile-readiness.md` | Record verified deviations or completion evidence |

The agent may update existing fixtures/tests that fail solely because
`ApplicationConfiguration` becomes richer. Do not change runtime behavior in
`packages/server`, `packages/db`, `packages/agent-runtime`, `packages/memory`,
`packages/observability`, `apps/cms`, or `packages/ui`.

Do not add dependencies or edit `pnpm-lock.yaml`. Use Zod through the existing
contracts package and keep readiness evaluation dependency-free.

## Domain contract

Extend `ApplicationConfigurationSchema` without adding application-specific
branches. Existing configurations must still parse through explicit defaults.
The normalized output must contain these concepts:

| Field                | Required normalized shape                                 | Rules                                                                               |
| -------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `platforms`          | Array of `ios`, `android`, or `web`                       | Unique, deterministic order, default empty                                          |
| `packageIdentifiers` | `{ iosBundleId, androidPackageName }`                     | Nullable strings; validate conventional reverse-DNS syntax; default both null       |
| `locales`            | `{ primary, supported }`                                  | BCP-47-shaped strings; supported is unique and must include primary                 |
| `hosts`              | `{ primary, additional }`                                 | Reuse `HostnamePattern`; lowercase, unique; primary may remain null for a draft     |
| `repositories`       | Array of `{ kind, url }`                                  | Kinds: `source`, `website`, `ios`, `android`; HTTPS URLs only; unique kind          |
| `stores`             | `{ appleAppId, googlePlayPackage }`                       | Nullable bounded identifiers; do not include credentials                            |
| `analytics`          | Existing IDs plus a stable first-party analytics identity | Keep GA4/Search Console compatibility; all values nullable bounded identifiers      |
| `lifecycleStage`     | Enum                                                      | `idea`, `prelaunch`, `launched`, `growth`, `maintenance`, `sunset`; default `idea`  |
| `goals`              | Bounded array                                             | Each goal has stable slug, title, optional target metric, and non-empty description |
| `policyVersions`     | Record of reviewed policy IDs to immutable revisions      | Bounded keys/values; default empty                                                  |
| `rolePackVersions`   | Record of role-pack IDs to immutable revisions            | Bounded keys/values; default empty                                                  |

Preserve `productSummary` and `contentPolicy`. Preserve the existing
`publicHost` and `locale` inputs as compatibility aliases for this slice because
current PageSpeed and CMS routing consume them. Normalize or cross-validate
them against `hosts.primary` and `locales.primary`; conflicting values must be
rejected rather than silently choosing one.

Do not place secrets, provider tokens, account IDs that confer authority, raw
analytics payloads, or product-specific medical/cultivation fields in this
contract.

## Readiness evaluator

Create a pure API in `packages/core/src/application-readiness.ts`:

```typescript
type ApplicationReadinessTarget = "activation" | "evidence.collect.pagespeed";

type ApplicationReadinessIssue = {
  code: string;
  path: string;
  message: string;
};

type ApplicationReadiness = {
  target: ApplicationReadinessTarget;
  ready: boolean;
  issues: readonly ApplicationReadinessIssue[];
};

function evaluateApplicationReadiness(
  configuration: ApplicationConfiguration,
  target: ApplicationReadinessTarget,
): ApplicationReadiness;
```

Issue codes and ordering are part of the public contract. Use stable lowercase
dot-separated codes and sort by `code`, then `path`. Return every applicable
issue in one evaluation.

Activation readiness requires:

- at least one platform;
- a primary locale included in supported locales;
- a primary host;
- the identifier required by every selected native platform;
- at least one goal;
- non-empty `policyVersions.product` and `rolePackVersions.marketing` entries;
- lifecycle stage other than `idea` or `sunset`.

PageSpeed readiness requires only a syntactically valid primary public host.
It must not require GA4, store IDs, repositories, model controls, publishing
controls, provider credentials, or an active application status. Those are
separate authorization/connection gates.

The evaluator must parse/validate its input at the boundary or accept only the
inferred normalized type; do not duplicate validation regexes from the
contracts package.

## Required behavior examples

The tests must include these concrete scenarios:

1. A complete generated third application, `forest-notes`, parses without any
   reference to Spore or Mycologist and is activation-ready.
2. A minimal legacy configuration containing `productSummary`, `locale`, and
   `publicHost` still parses and receives deterministic defaults.
3. iOS without `iosBundleId` and Android without `androidPackageName` report
   separate exact issues.
4. Conflicting legacy/new primary host or locale values are rejected.
5. Duplicate platforms, locales, repository kinds, hosts, goals, or unsafe
   HTTP repository URLs are rejected.
6. A draft with only a primary host is PageSpeed-ready while still not
   activation-ready.
7. Empty policy/role revisions and unsupported lifecycle stages are rejected.
8. Serialized normalized configuration contains no `undefined`, secret-like
   field, token, password, or application-specific key.

Use fixtures for Spore, Mycologist, and `forest-notes` only to prove the same
schema treats them identically. Do not add slug switches or named product
registries.

## Non-goals and forbidden shortcuts

- No schema migration or new table.
- No activation/status command.
- No Payload or legacy React form.
- No provider health or `IntegrationConnection` model.
- No environment-variable fallback removal.
- No OpenSoul, GA4, Search Console, store API, or repository API call.
- No automatic enabling of model, external-action, or publishing controls.
- No widening of application data visibility or cross-application reuse.
- No backward-compatibility adapter beyond the two explicit `publicHost` and
  `locale` aliases.

If a requirement appears to need any forbidden area, stop and record it under
“Deferred findings” in this document instead of expanding the slice.

## Verification

Run from the repository root:

```bash
./node_modules/.bin/vitest run \
  packages/contracts/test/contracts.schemas.test.ts \
  packages/core/test/application-readiness.test.ts
./scripts/typecheck.sh
./node_modules/.bin/eslint \
  packages/contracts/src/operator.ts \
  packages/contracts/test \
  packages/core/src/application-readiness.ts \
  packages/core/test/application-readiness.test.ts
./node_modules/.bin/prettier --check \
  packages/contracts/src/operator.ts \
  packages/contracts/test \
  packages/core/src/application-readiness.ts \
  packages/core/src/index.ts \
  packages/core/test/application-readiness.test.ts
git diff --check
```

Then run `./scripts/quality.sh`. Do not lower coverage thresholds or add new
coverage exclusions.

## Definition of done

- The normalized configuration schema includes every field above with bounded,
  strict validation and deterministic defaults.
- The pure evaluator returns complete, stable, ordered readiness issues.
- Existing create/update contracts continue to use
  `ApplicationConfigurationSchema`; no parallel application DTO is introduced.
- Spore, Mycologist, and a generated third app pass isolation-neutral fixtures.
- Focused and full quality checks pass.
- The implementation is one commit based on `94b4ec1` and the final handoff
  lists changed files, verification results, and any deferred findings.

## Integration handoff

Commit with a message such as:

```text
feat(onboarding): add application profile readiness contracts
```

Return the commit hash. Do not merge, rebase onto the primary agent's moving
branch, or resolve unrelated conflicts. The primary agent will integrate the
commit after M02-S02 and will own the later persistence/status/Payload workflow.

## Deferred findings

- `apps/cms/src/components/DashboardCommands.tsx` (lines 145-157) builds the
  create-application configuration literal and annotates it
  `satisfies ApplicationConfiguration`. Because the normalized
  `ApplicationConfiguration` output now always carries `locales`, `hosts`,
  `platforms`, `packageIdentifiers`, `analytics.firstPartyAnalyticsId`,
  `repositories`, `stores`, `lifecycleStage`, `goals`, `policyVersions`, and
  `rolePackVersions`, that literal no longer satisfies the output type, so
  `tsc -p apps/cms` fails (two TS errors). This slice explicitly forbids
  modifying Payload components, so the primary agent must resolve it during
  integration — either by adding the normalized default fields to the literal
  or by typing it against the configuration *input* shape instead of the
  normalized output shape. This is the only blocker to a clean
  `./scripts/typecheck.sh`.

## Slice completion evidence

Implemented as one commit on branch `m03-s01a/application-profile-readiness`
from `94b4ec1`.

Changed files:

- `packages/contracts/src/operator.ts` — enriched `ApplicationConfigurationSchema`
  with `platforms`, `packageIdentifiers`, `locales`, `hosts`, `repositories`,
  `stores`, `analytics.firstPartyAnalyticsId`, `lifecycleStage`, `goals`,
  `policyVersions`, and `rolePackVersions`; keeps `publicHost`/`locale` as
  compatibility aliases normalized against `hosts.primary`/`locales.primary`
  (conflicts rejected); deterministic defaults; duplicate/HTTPS rejection.
- `packages/core/src/application-readiness.ts` — pure
  `evaluateApplicationReadiness(configuration, target)` for `activation` and
  `evidence.collect.pagespeed`, with stable lowercase dot-separated issue codes
  sorted by code then path.
- `packages/core/src/index.ts` — exports the evaluator.
- `packages/contracts/test/contracts.schemas.test.ts` — Spore, Mycologist, and
  `forest-notes` fixtures proving schema neutrality; legacy-default, conflict,
  duplicate/HTTPS rejection, empty-revision, and serialization tests.
- `packages/core/test/application-readiness.test.ts` — readiness behavior tests.
- `packages/db/test/application-store.test.ts` and
  `packages/server/test/create-app.test.ts` — fixtures updated solely because
  `ApplicationConfiguration` became richer (allowed by the slice).

Verification:

- `vitest run packages/contracts/test/contracts.schemas.test.ts packages/core/test/application-readiness.test.ts`
  — pass (29 tests).
- `vitest run` (full suite) — 395 passed, 10 skipped.
- `scripts/test.sh` (coverage) — coverage thresholds met.
- `eslint` on changed files — clean.
- `prettier --check` on changed files — clean.
- `git diff --check` — clean.
- `scripts/typecheck.sh` — all projects clean except the deferred
  `apps/cms/src/components/DashboardCommands.tsx` finding above.
- `scripts/quality.sh` — passes prettier and eslint; stops at `typecheck.sh`
  solely on the deferred finding above.
