# Parallel implementation plan: M15-S01a repository and CI evidence

Status: **implemented, wired, and fixture/PostgreSQL-tested; operator binding
workflow follows in [M15-S01b](parallel-slice-m15-s01b-operator-repository-bindings.md);
credentialed GitHub canary remains**.

## Outcome and ownership

Bind each Lantern application to explicit repositories and ingest immutable
read-only GitHub issue, pull-request, commit, review, and check-run evidence.
Own new `repository-evidence` contracts, GitHub read adapter, store, collector,
route and tests. Implemented as migration `0051_repository_ci_evidence.sql`.

Do not create issues, branches, commits, comments, reviews, or pull requests.
Do not alter M15-S03 delivery-gate evaluation; this slice supplies attested
inputs that a later integration can consume.

## Implement the slice

1. Define an application-scoped repository binding: provider, installation or
   credential reference, immutable repository identity, allowed base branches,
   issue project, CI workflows, owners, and capability grants.
2. Use an official GitHub App/API client with least-privilege read scopes.
   Revalidate installation, owner, repository ID, and branch on every run;
   repository names alone are not authority.
3. Normalize exact issue/PR/commit SHA, review state, check suite/run identity,
   workflow revision, timestamps, result, artifact references, and source URL
   into immutable evidence. Preserve reruns and conflicting checks.
4. Add cursor-safe scheduled/manual collection and application-scoped reads.
   Treat missing permissions, partial pagination, deleted refs, and stale checks
   explicitly.
5. Define Paperclip/OpenSoul linkage fields as external references only. Lantern
   remains evidence authority; neither task system becomes a second issue
   tracker.

## Acceptance evidence

- Repository-ID and installation mismatches, cross-application references,
  ungranted branches/workflows, and moved default branches fail closed.
- Duplicate deliveries and poll replay are idempotent; force-push and CI rerun
  histories remain auditable.
- A passing check for another SHA, workflow, repository, or stale run cannot be
  selected as current.
- Prompt injection in issue or PR text remains inert and bounded.
- PostgreSQL tests prove application isolation and deterministic current-state
  projection; sanitized VCR fixtures cover pagination and provider errors.

Run focused tests, serialized PostgreSQL tests, production build, and
`./scripts/quality.sh`. Real GitHub App proof is required before claiming
real-service tested.
