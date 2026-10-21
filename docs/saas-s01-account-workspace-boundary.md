# SaaS-S01: private workspace provisioning and explicit staff access

Parent: [SaaS MVP plan](saas-mvp-plan.md), epic #205; implementation ticket #206.
Confirmed: owner-only private workspace per registration; managed provider keys
with workspace limits; teams, billing and guided onboarding deferred.

## One outcome

A Better Auth account can provision and read exactly its private workspace but
does not thereby gain Lantern's global operator APIs. Existing Payload staff
authentication remains separate. No customer application mutation or billed
model dispatch is introduced here.

Base at planning: `7a6068b` (preserve the committed OpenTelemetry upgrade). Record
the exact base/current fingerprints and evidence on the local board, not here.

## Canonical data

Add migration `0097_saas_account_workspaces.sql` and matching Drizzle definitions:

- `account_workspaces`: `user_id` text primary key referencing Better Auth's
  existing `"user".id`; unique `company_id` UUID referencing `companies.id`;
  `created_at timestamptz`. The company is the existing company model.
- `platform_operator_grants`: `user_id` text primary key referencing `"user".id`,
  `created_at timestamptz`. Presence is explicit platform privilege, not workspace
  ownership. No role field accepted by public signup or customer requests.
- Restrict deletion of mapped account/company records until an explicit future
  account-closure/retention flow handles them. Do not cascade financial/audit
  history. No automatic operator grants for existing users or first signup.
- Versioned shared `AccountWorkspace` projection: company ID, name, creation time;
  never return another account's IDs, email, credentials or auth/session rows.

Provision under one transaction, locking the existing authenticated user row
before checking the mapping. Missing user fails closed. Insert one new company
and mapping, then durable audit in the same transaction. Concurrent/replayed
provisioning for a user returns the original company without creating extra
companies or duplicate creation audit. There is no caller-selected company ID,
no GET side effect and no automatic app, budget credit or model call. Create the
company paused; this is an additional safe default, not a substitute for the
workspace spending enforcement required before customer execution.

## Application service and HTTP

Use `PostgresAccountAccessStore` on the existing process SQL connection/pool and
one `AccountAccessService` for provisioning/grant mutations. Controllers and CLI
must not duplicate validation, audit or persistence. Keep audit transaction-bound;
operational success logs occur after commit, errors are normalized and propagated.
Platform-grant audit explicitly names the platform identity realm (no fabricated
application/company); workspace creation audit names the new canonical company.

Mount `/api/account/workspace` before the global operator-only `/api` guard:

- `GET`: authenticate the Better Auth account and return only its current
  workspace, or `null` if not yet provisioned; do not create anything.
- `POST`: trusted-origin check, real account authentication, strict empty object
  body; provision/return only that account's workspace. Reject company/user/role,
  spending-limit and other unknown fields. The response may include `created`
  to distinguish creation from an idempotent retry. No body identity is trusted.

Keep `resolveSession` as the raw identity adapter. Add an operator-only adapter
used by the **production default** `createApp` session resolver: resolve actual
Better Auth identity, then freshly read `platform_operator_grants`; absent grant
means no operator session. Never authorize from cached user/session role data.
Existing injected `sessionResolver` remains an explicitly trusted operator-test/
embedding seam; it is not a customer/public authentication path. Tests of this
boundary must use real Better Auth and no injected resolver.

The new account router uses raw authenticated identity, not the operator-only
adapter. Staff privilege does not select or grant access to another user's
private workspace through the account route. Do not change password/session
implementation, enable signup by default, enroll customers in Payload admin,
expose generic commands or weaken existing service-auth/origin checks.
If `createApp` has only a trusted injected operator resolver and no Better Auth
instance, the customer account routes fail closed; never reinterpret that
operator-test/embedding seam as an arbitrary customer's session.

## Audited local staff-access utility

Add `scripts/account-access.mjs grant|revoke --user-id <opaque-auth-id>
--reason <machine_reason_code>`. Reuse existing configuration/database helpers
and compiled application service; no dependencies, extra pool or inline SQL in
the script. Database-administrator-only, not an HTTP endpoint or customer tool.
Use a fixed truthful system actor such as `account-access-cli`, not a fabricated
human identity. Require the target account to exist. Repeated grant/revoke is
idempotent; changed privileges and reason codes have durable audit. Revoke must
affect an already-issued session's next request. Close the DB in `finally`, log
normalized failures, use nonzero exit, never print secrets/cookies/email.

This intentionally changes staff bootstrap: pre-existing Better Auth accounts
need an explicit grant. Do not automatically trust them for compatibility.
Payload staff login/relay remains unchanged. Document exact build/env invocation
and the privilege boundary; do not grant any real account during development.

After applying migrations with the normal deployment procedure, a trusted database
administrator can use an existing Better Auth account's opaque ID:

```sh
pnpm build
node --env-file=.env scripts/account-access.mjs grant --user-id '<auth-user-id>' --reason initial_admin
node --env-file=.env scripts/account-access.mjs revoke --user-id '<auth-user-id>' --reason access_removed
```

Run from the repository root. The utility uses `DATABASE_URL` or the existing
`DATABASE_URL_FILE` configuration; it does not create an auth account or grant
Payload access. Supply only a machine-readable reason code, never an email or
free-form personal information. Possession of database credentials is privileged;
this command must never be exposed as a customer API.

## Owned paths (freeze before implementation)

Production:

1. `packages/contracts/src/account-workspaces.ts` (new)
2. `packages/contracts/src/index.ts`
3. `packages/db/migrations/0097_saas_account_workspaces.sql` (new)
4. `packages/db/src/schema.ts`
5. `packages/db/src/account-access-store.ts` (new)
6. `packages/db/src/index.ts`
7. `packages/server/src/account-access-service.ts` (new)
8. `packages/server/src/routes/account-workspace.ts` (new)
9. `packages/server/src/auth.ts`
10. `packages/server/src/app.ts`
11. `scripts/account-access.mjs` (new)

Tests:

1. `packages/server/test/auth.test.ts`
2. `packages/server/test/account-access-service.test.ts` (new)
3. `packages/server/test/account-workspace.integration.test.ts` (new; the ONE
   guarded PostgreSQL suite in the focused manifest)
4. `scripts/test/account-access.test.ts` (new, if needed for CLI refusal/cleanup;
   test the real entrypoint rather than a standalone surrogate parser)

Docs: this specification and `saas-mvp-plan.md` (owned by Sol). No other file or
dependency change without a recorded scope update. Aim at <=1,000 changed
production lines. No new auth library, ORM, task framework, signup wizard,
invitation machinery, billing system, schema-per-tenant model or customer UI.

## Adverse-case matrix and acceptance

| Case                                                         | Required independent expectation                                                                            |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Real account signup/session, no staff grant                  | Own workspace API works; global application/budget/fleet APIs refuse and do not mutate/call providers       |
| Signup/request includes role, company or user override       | Cannot self-grant or choose another workspace; strict workspace body rejects unknown fields                 |
| Two accounts + concurrent/repeated provisioning              | Exactly one distinct company per account; one creation audit each; no orphan companies                      |
| Missing/revoked/deleted auth identity                        | Refuse before provisioning; no partial company/mapping/audit                                                |
| Staff grant then revoke with the same auth cookie            | Operator access allowed only while canonical DB grant exists; cookie/user claims cannot override revocation |
| Database or audit failure                                    | Roll back mapping/company/grant, log normalized failure, propagate; never return success or silently permit |
| Staff cookie, customer-supplied company header, foreign UUID | Account API still returns only the authenticated account's mapping                                          |
| Customer uses Payload/internal service channel               | No staff session/bearer secret inferred from account cookie or spoofed service headers                      |
| GET/foreign origin/unauthenticated POST                      | GET never provisions; origin/auth refusals have no writes                                                   |
| Migration with pre-existing account                          | No automatic platform grant; repeat migrations preserve hashes and data                                     |

Use actual production `createApp`, Better Auth HTTP handlers/cookies and real
PostgreSQL in the guarded integration suite, not an injected operator resolver or
fake HTTP status proof. Exercise the same SQL pool, mappings, audit rows and
rollback. Reuse the existing isolated-schema fixture recipe; serialize bootstrap
and never use `TEST_DATABASE_URL`. Pure tests can cover malformed inputs and
logging/error contracts, but do not replace these production-path assertions.

Build changed workspace exports before tests; run focused formatting/lint,
contract/db/server typechecks, explicit workspace ESLint, and cheap static checks
before committed-range independent review. This is a high-risk auth/SQL change:
complete current review plus canonical build, serial required PostgreSQL and
quality/coverage are mandatory before marking it accepted. Retain all failed
reports. No paid model/provider call or live account grant is needed.

## Honest handoff to S02–S04

S01 can establish an account/workspace/staff separation. It does not make
application creation tenant-safe, meter all usage, impose workspace caps, create
a customer dashboard or make public signup production-ready. Those later slices
must not bypass this boundary by calling unrestricted staff stores/commands.
