# SaaS-S02: owned applications and customer portal

Card207; depends on accepted S01. Parent: [SaaS plan](saas-mvp-plan.md).

## Outcome

Better Auth signup/sign-in, explicit private-workspace provision, owned app
creation/list/detail/product-summary editing at `/account` in the existing Next
deployment. No Payload staff enrollment, execution, billing or onboarding wizard.
Public signup stays opt-in/disabled by default; public release is a later gate.

Allow duplicate display names. Generate globally unique internal `app-<UUID>`
slugs server-side and use UUID customer routes. Do NOT relax global slug
uniqueness: existing Payload content uses that namespace. Vanity slugs wait until
content relations use canonical IDs. This replaces the earlier compound-slug plan.

## Authoritative implementation

Extract the existing application/config/controls/budget INSERT body into one
database helper used by staff and customer creation. Require explicit validated
company UUID at the store boundary, no missing-scope fallback. Staff request
schema stays unchanged. `ApplicationCommandService` receives explicit trusted
staff-company constructor context, forwards it to create; customer creation uses
the same DB helper with owner-derived company. Server config adds
`LANTERN_OPERATOR_COMPANY_ID`, default seeded bootstrap company, composed in
index/app. This is staff configuration, never customer input. Update actual
callers/fixtures, not a compatibility shim in the store.

Customer store/service reads join `account_workspaces` on the actual auth user.
Creation locks that existing user before resolving workspace, matching S01.
No mapping refuses. Strict create input: UUID `requestId`, `name`,
`productSummary`; key is not an application/owner selection. Generate app UUID,
internal slug, UTC, draft, all controls false, zero model allowance, canonical
default configuration containing the supplied summary. Projection: app UUID,
name, internal slug, status, summary and timestamps only. Never full staff config.

Migration0098 adds `account_application_requests`: owner/company/request key,
canonical parsed-input digest, application UUID. Restrictive auth/company and
composite company/application references. Under user lock, matching owner/key
replay returns the same owned app; changed input409. Another customer may reuse
the key. App, receipt and durable creation audit are one transaction. Helper
does not duplicate staff caller's audit. Log customer success after commit and
normalized errors on failure. No provider/model calls or raw personal data logs.

Summary edit is a distinct customer intent: strict `{productSummary}`, owned
app/config lock, draft only, atomic JSON field update preserving all other
configuration, version/timestamp increment, same-transaction durable audit.
Foreign/absent app share404; owned non-draft409. All customer mutations go
through this application service, not route SQL or duplicated controller policy.

## Transport and UI

`/api/account/applications` mounts before operator guard, real Better Auth only;
injected staff resolvers never authenticate customers. GET list/detail are
read-only; POST201 new/200 replay; PATCH `/:applicationId` edits summary. Strict
schemas; trusted-origin mutations; canonical user, never body/header scope.
Map expected errors to non-disclosing4xx and log security/policy refusals.

`/account` uses same-origin Better Auth HTTP APIs for signup/signin/signout,
then explicit idempotent workspace provision. Interrupted provision can retry;
GET never provisions. Forms provide busy/error/empty states; no raw error body,
staff navigation, service credentials or arbitrary redirect. Generate one create
key per logical operation and retain payload/key across ambiguous retry; disable
duplicates while in flight. Never automatically replay a mutation.

Next development rewrites only `/api/auth/*` and `/api/account/*` to trusted
server origin (default loopback3210), not a generic staff proxy. Production
Nginx already routes `/api/` to server; add `/account` to CMS routes in native and
Docker fixture config. Document trusted origins/signup opt-in and launch limits.

## Frozen ownership

Production: contracts `account-applications.ts` + index; DB `application-create.ts`,
`application-store.ts`, `account-application-store.ts`, index/schema and
`migrations/0098_account_application_requests.sql`; server
`account-application-service.ts`, `routes/account-applications.ts`,
`application-command-service.ts`, app/config/index; CMS
`src/app/(customer)/layout.tsx`, `src/app/(customer)/account/page.tsx`,
`src/components/AccountWorkspace.tsx`, `src/account-client.ts`, next.config.mjs;
`deploy/nginx/lantern.conf`, `deploy/docker/nginx.conf`. Root owns this spec and
master plan. Exact paths and test files are frozen in the task manifest before
implementation; no dependency changes or unapproved extra files.

Tests: extend real `server/test/account-workspace.integration.test.ts` (ONE
guarded PG file in focused manifest), add account application service and CMS
client/render tests, update exact direct-create fixtures and config/command
tests identified in root handoff. Report extra type-required files before edits.

## Adverse cases and exit

- Two real sessions independently create/list/read/edit apps with duplicate
  names; foreign UUIDs and spoofed scope refuse with no writes/provider effects.
- Concurrent same-owner/key creation yields one app/receipt/audit; changed
  input409; another owner reuses key independently. Audit failure rolls back
  creation and edit at actual transaction boundary, no orphan controls/budgets.
- Missing workspace/session, bad origin/unknown input have no side effects.
  Defaults and explicit company are checked independently in PostgreSQL.
- Plant a staff-only config field; summary edit preserves it. Valid foreign and
  non-draft cases exercise intended refusal, not unrelated missing prerequisites.
- Staff creation propagates configured company; normal staff behavior remains.
- Client tests verify exact payload/cookies, retained key after ambiguity,
  no in-flight duplicate and generic errors; rendered customer forms have no
  staff controls. Full rendered two-customer end-to-end check follows in S06.

Build changed exports, focused checks, full cheap formatting/static checks before
review, committed independent review, canonical build/serialPG/quality. This
slice is not token metering, aggregate spending enforcement or public readiness.
