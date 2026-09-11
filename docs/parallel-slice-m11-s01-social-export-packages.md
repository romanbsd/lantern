# Parallel implementation plan: M11-S01 social export packages

Status: implemented and reconciled on the integration branch; no social provider write authority is included.

Review reconciliation: PostgreSQL now binds package, campaign, deliverable, revision, and package digest exactly. Manual publication time cannot predate the package revision or exceed the clock-skew window. Idempotent retry audit wording remains a follow-up for M11-S02.

Implement deterministic, versioned social-channel export packages and an evidence-backed archive for manual publication, without social credentials or automatic provider writes.

> **Parallel-work boundary:** this slice can be built before the formal M10 → M11 autonomy gate because it produces operator-reviewed export artifacts only. It must not publish, authenticate to social networks, listen for replies, or infer campaign outcomes. At dispatch, branch from the latest clean integration commit and record it in the handoff; `d018553` is the planning baseline.

## Deliver the operator outcome

An authorized operator selects an application-scoped campaign social deliverable and submits platform-ready copy, media references, accessibility text, destination links, account reference, schedule, thread structure, and checklist. Lantern validates the package against a versioned deterministic constraint pack, stores an immutable revision and digest, and returns a portable JSON and Markdown export.

After a human publishes it outside Lantern, the operator can archive the observed remote URL and publication time against that exact package revision. Lantern records immutable publication evidence without claiming the content was published automatically or caused an outcome.

```mermaid
flowchart LR
    C[(Campaign social deliverable)] --> B[Build export package]
    A[(Reviewed asset revisions)] --> B
    P[Versioned platform constraints] --> V[Deterministic validation]
    B --> V
    V --> S[(Immutable package revision)]
    S --> X[JSON and Markdown export]
    X --> H[Human publication]
    H --> R[Manual publication archive]
    R --> E[(Immutable remote URL evidence)]
```

This completes M11-S01 only. The formal M11 milestone remains downstream of M10 because publishing authority and outcome-driven learning are not introduced here.

## Reuse existing campaign and artifact seams

| Existing seam                                             | How this slice uses it                                                                                                     |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/campaigns.ts`                     | Require a campaign deliverable whose channel is `social`; reuse campaign calendar schedule and exact deliverable revision. |
| `packages/db/src/campaign-store.ts`                       | Hydrate the authoritative campaign/deliverable and reject stale revisions; do not create a second campaign model.          |
| `packages/db/src/asset-review-store.ts` and asset records | Require exact application-owned asset revisions and their review state.                                                    |
| `packages/adapters/src/s3-artifact-blob-store.ts`         | Reference large media artifacts by canonical IDs/URLs; never copy binary media into package JSON.                          |
| `packages/db/src/evidence-store.ts`                       | Record manual publication as an observation with provenance and exact package digest.                                      |
| `packages/server/src/operator-command-service.ts`         | Create package revisions and publication observations through one mutation service.                                        |

Do not reuse Payload-specific publication tables or adapters for social state. Payload remains a dashboard and owned-web publisher, not the canonical social-package store.

## Own the social export surface

The implementing agent owns these production areas and tests:

| Path                                              | Intended change                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `packages/contracts/src/social-exports.ts`        | Strict package, constraint, export, and manual-publication schemas.                         |
| `packages/core/src/social-exports.ts`             | Versioned constraint registry, validator, digest input, UTM builder, and Markdown renderer. |
| `packages/db/src/social-export-store.ts`          | Application-scoped immutable revisions, idempotency, and publication archive.               |
| `packages/db/src/schema.ts` and one migration     | Add social package revisions and manual publication observations.                           |
| `packages/server/src/routes/social-exports.ts`    | Add create/read/export/archive application routes.                                          |
| `packages/server/src/operator-command-service.ts` | Add the canonical create and archive mutations.                                             |
| `packages/server/src/app.ts`                      | Wire routes and store.                                                                      |
| Corresponding tests                               | Add contract, validator, rendering, PostgreSQL, route, isolation, and log-safety coverage.  |

The integrator assigns the migration filename at dispatch. Confirm it is unused before editing; never renumber or alter existing migrations.

Do not modify `packages/agent-runtime`, `packages/publishing`, `packages/adapters` provider clients, `packages/memory`, `packages/mnemon`, `apps/cms`, Docker/systemd files, or `pnpm-lock.yaml`. The slice needs no new dependency.

## Define one provider-neutral package model

Create strict schemas for these concepts:

### Social constraint pack

A constraint pack is code-owned, versioned configuration—not a provider response or mutable database row. Each pack has:

- stable key and semantic revision;
- platform and placement slugs;
- maximum post and alt-text lengths;
- maximum thread items, media items, hashtags, and URLs;
- allowed media kinds and per-kind aspect/size metadata requirements;
- whether alt text, destination URL, and account reference are required;
- whether links belong in copy or a separate field;
- checklist item definitions;
- effective date and source/reference notes.

Ship a small useful first registry:

```text
generic_post@1
instagram_feed@1
linkedin_post@1
x_post@1
```

These are deterministic packaging constraints, not claims that Lantern has verified every live platform rule. Their versions are embedded in package revisions so later corrections do not rewrite history. A new platform is a new reviewed constraint pack and tests, not a schema migration or `switch` spread across services.

### Social export package request

The request contains:

| Field                                  | Invariant                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `requestId`                            | UUID idempotency key retained across retries.                                                                                         |
| `campaignId`, `campaignRevision`       | Exact active/draft campaign in the route application.                                                                                 |
| `deliverableId`, `deliverableRevision` | Exact deliverable with channel `social`.                                                                                              |
| `constraintPack`                       | Exact registered key and revision.                                                                                                    |
| `accountRef`                           | Credential-free bounded operator label such as `mycologist-instagram-main`; not a token or provider account object.                   |
| `locale`                               | BCP-47-shaped locale allowed by the application/product pack.                                                                         |
| `copy`                                 | Bounded primary copy after line-ending normalization; no hidden truncation.                                                           |
| `thread`                               | Ordered bounded continuation items with stable local keys.                                                                            |
| `media`                                | Exact application-owned asset and asset-revision IDs, role, MIME type, checksum, optional dimensions/duration, and required alt text. |
| `destination`                          | Credential-free HTTPS URL plus structured UTM fields.                                                                                 |
| `scheduledAt`                          | Nullable timestamp that must agree with campaign calendar bounds.                                                                     |
| `checklist`                            | Explicit completed/waived state for every constraint-pack checklist item; waivers require a reason.                                   |
| `sourceEvidenceIds`                    | Application-scoped immutable evidence supporting claims and creative choices.                                                         |

Reject secret-like fields, arbitrary provider payloads, embedded media bytes/base64, unresolved asset URLs, unknown constraint packs, duplicate thread/media keys, and unrecognized checklist items.

Build the destination URL from structured UTM fields in deterministic key order. Accept only `https`, no credentials or fragments, and preserve non-tracking query parameters. Require `utm_source`, `utm_medium`, and `utm_campaign`; allow bounded `utm_content` and `utm_term`. The package stores both structured fields and the canonical generated URL.

## Validate without rewriting content

Expose pure functions:

```typescript
function validateSocialExportPackage(
  input: SocialExportPackageInput,
  constraintPack: SocialConstraintPack,
): SocialExportValidation;

function socialExportPackageSha256(
  revision: SocialExportPackageRevision,
): string;

function renderSocialExportMarkdown(
  revision: SocialExportPackageRevision,
): string;
```

Validation returns all issues in stable `code`, `path` order. It never truncates copy, removes hashtags, rewrites alt text, changes schedule, chooses media, or calls a model. At minimum validate:

- code-point length rather than UTF-16 storage length;
- thread and media counts;
- media MIME/type and required metadata;
- non-empty alt text where required and absence of alt text on unsupported media;
- HTTPS destination and deterministic UTM construction;
- account reference and locale;
- complete checklist or explicit waiver reason;
- campaign/deliverable revision and calendar schedule;
- exact asset review/approval state required by current content policy;
- absence of credential-like URL/userinfo fields.

The renderer must produce stable Markdown from the canonical revision: package identity/digest, platform/placement, account, schedule, copy/thread blocks, media manifest with checksums and alt text, destination URL, and checklist. Re-rendering the same revision is byte-identical.

## Persist immutable revisions and observations

Add `social_export_packages` and `social_export_package_revisions`, or an equivalent normalized pair, with mandatory company/application scope. The stable package identity binds one campaign deliverable; every edit creates a new positive revision with a canonical digest. Store exact campaign, deliverable, asset revisions, constraint-pack revision, source evidence, actor, request ID, and timestamps.

Enforce:

- application plus request ID is unique;
- equivalent retry returns the existing revision;
- changed content under the same request ID conflicts;
- revision creation locks and verifies current campaign/deliverable/asset rows;
- no update rewrites an earlier package revision;
- cross-application campaign, evidence, or asset references appear missing;
- only a fully valid revision can be exported or archived as published.

Add `social_manual_publications` keyed to an exact package revision and digest. Store remote HTTPS URL, observed publication time, actor, optional credential-free remote post ID, archive request ID, and linked evidence ID. Do not store cookies, OAuth state, access tokens, HTML pages, engagement counts, or provider responses.

The publication evidence source is `social:manual_publication`. It states only that an operator attested to the observed URL and time for the exact exported package. It is not an external-write audit record and does not claim provider acceptance, reach, conversion, or causality.

## Expose bounded operator routes

Add application-scoped routes:

```text
POST /api/applications/:applicationId/campaigns/:campaignId/social-exports
GET  /api/applications/:applicationId/campaigns/:campaignId/social-exports
GET  /api/applications/:applicationId/social-exports/:packageId/revisions/:revision
GET  /api/applications/:applicationId/social-exports/:packageId/revisions/:revision/export.json
GET  /api/applications/:applicationId/social-exports/:packageId/revisions/:revision/export.md
POST /api/applications/:applicationId/social-exports/:packageId/revisions/:revision/manual-publications
```

Mutating routes parse and delegate to `OperatorCommandService`. Read routes call the scoped store/read service. JSON and Markdown responses are derived from the stored canonical revision, never from request input. Set explicit content types and safe download filenames.

No route accepts a provider credential, performs a remote fetch, follows a URL, or creates an `ExternalAction`.

## Handle failures explicitly

| Condition                                 | Required behavior                                            |
| ----------------------------------------- | ------------------------------------------------------------ |
| Stale campaign/deliverable/asset revision | Conflict with stable issue; create nothing.                  |
| Non-social deliverable                    | Reject; never coerce its channel.                            |
| Missing review/approval                   | Return validation issues and persist no exportable revision. |
| Cross-application reference               | Return scoped not-found response.                            |
| Unknown or changed constraint pack        | Reject; never silently use latest.                           |
| Equivalent retry                          | Return existing package revision or publication observation. |
| Same request ID with changed content      | Conflict; preserve original.                                 |
| Invalid remote publication URL            | Reject and persist no evidence.                              |
| Database failure                          | Roll back package/publication and evidence atomically.       |

Log application/campaign/deliverable/package/revision IDs, constraint-pack key/revision, request ID, actor, digest, issue codes, evidence ID, and result. Never log copy, alt text, full URLs with query strings, product-private evidence, or media content.

## Prove the behavior

Required tests:

1. The same valid input renders byte-identical JSON, Markdown, UTM URL, and digest.
2. Unicode length boundaries are evaluated correctly and content is never silently truncated.
3. Every initial constraint pack has golden valid/invalid fixtures.
4. Missing alt text, invalid media type, excessive thread/media count, bad URL, incomplete checklist, and schedule outside campaign bounds fail deterministically.
5. Only exact reviewed/approved asset revisions from the same application are accepted.
6. Spore, Mycologist, and a generated third application cannot reference one another's campaign, evidence, package, or asset.
7. Equivalent create/archive retries produce one durable result; conflicting retries fail.
8. Editing a package creates a new immutable revision and leaves prior exports byte-identical.
9. Manual archive records exact revision/digest and one immutable evidence record, but no `ExternalAction` or provider call.
10. Remote URL validation rejects credentials, fragments, non-HTTPS schemes, and secret-like query values.
11. A seeded prompt injection remains inert copy and is never interpreted by the validator or renderer.
12. Real PostgreSQL tests assert revision uniqueness, foreign-key scope, transaction rollback, evidence linkage, and manual-publication isolation.

## Verify before handoff

Run:

```bash
./node_modules/.bin/vitest run \
  packages/contracts/test/social-exports.test.ts \
  packages/core/test/social-exports.test.ts \
  packages/db/test/social-export-store.integration.test.ts \
  packages/server/test/social-export-routes.test.ts
./scripts/postgres-verify.sh
./scripts/typecheck.sh
./scripts/quality.sh
git diff --check
```

Run PostgreSQL extension/bootstrap suites serially and keep coverage above thresholds with margin.

## Keep these items out of scope

- OAuth, credentials, social API clients, Postiz, Late.dev, scheduling, cancellation, or automatic publication.
- Social listening, comments, replies, moderation, or crisis workflow.
- Engagement collection, attribution, outcome evaluation, or autonomy promotion.
- Generating copy/media with an LLM; this slice packages already-reviewed content.
- Payload dashboard changes.
- Provider-specific account objects as canonical domain state.
- Binary media storage or transformation.

## Meet the definition of done

- A campaign social deliverable can produce a deterministic, immutable, portable export revision.
- Package validation is versioned code and never silently edits operator content.
- Manual publication archives an exact revision and immutable evidence without claiming an automated effect.
- Application isolation, exact revision binding, idempotency, hostile input, and transaction behavior are proven against PostgreSQL.
- No credential, provider write, `ExternalAction`, agent call, or social outcome inference exists.
- Focused and full verification passes.
- The handoff reports base commit, migration filename, changed files, test commands/results, deferred findings, and commit hash.

Use commit message:

```text
feat(social): add deterministic export packages
```
