# SaaS operator runbook

This is a cautious, operator-driven procedure for the current local SaaS
implementation. Local tests and staged fixtures are not production proof. Do
not treat registration readiness, SMTP `verify()`, a health check, or this
checklist as authorization to activate a public service. Billing, teams,
self-service integration setup, automated retention, and automated account
deletion are not provided.

## Keep public signup closed until activation is approved

The default is `LANTERN_SIGNUP_ENABLED=false`. Keep it false until the public
endpoint, domain/TLS/origin configuration, real inbox delivery, staff inventory,
rollback, and staged two-owner acceptance have all been independently reviewed.
Changing this setting is an operator release action, not a customer setting.

The service requires all three settings for public signup:

```dotenv
LANTERN_SIGNUP_ENABLED=true
LANTERN_AUTH_SMTP_URL=
LANTERN_AUTH_EMAIL_FROM=accounts@example.com
```

Set `LANTERN_AUTH_SMTP_URL` to an operator-managed SMTPS or mandatory-STARTTLS
URL with certificate validation. Do not put SMTP credentials in a tracked file
or tenant input. Prefer the existing secret-file convention:

```dotenv
LANTERN_AUTH_SMTP_URL_FILE=/run/secrets/lantern-auth-smtp-url
```

Leave the non-`_FILE` variable unset when using `_FILE`; keep the secret file
readable only by the service account. Set `LANTERN_AUTH_EMAIL_FROM` to the
verified sender mailbox (display-name syntax is not accepted). A missing or contradictory mail/signup
configuration must fail closed. Restart the service using the deployment's
normal process manager after changing environment settings; do not print the
SMTP URL or credentials while diagnosing startup.

Before opening registration, create a test account through the compiled portal
and verify actual receipt at a controlled inbox. Confirm that the delivered
link reaches the expected HTTPS origin and that verification is followed by an
explicit sign-in. Nodemailer's `verify()` only tests SMTP connectivity,
authentication, and TLS; it does not prove sender acceptance or delivery to a
recipient inbox. Do not use it as the release check.

Check the externally configured trusted origins, TLS certificate/renewal,
reverse-proxy behavior, cookie domain/security, and access-log/referrer
redaction for normal and malformed auth-token paths. Never expose reset or
verification URLs in support tickets, screenshots, logs, analytics, or
referrers.

## Inventory privileged staff accounts

Run this read-only query using the approved database read-only connection. The
Better Auth user ID—not email—is the grant identity. Review every returned
grant with its owner and verify that the account is expected and email-verified
before release. This query is an inventory, not a grant/revoke operation.

```sql
SELECT u.id AS auth_user_id,
       u.email,
       u.email_verified,
       g.created_at AS grant_created_at
FROM platform_operator_grants AS g
JOIN "user" AS u ON u.id = g.user_id
ORDER BY g.created_at, u.id;
```

To inspect account/workspace ownership without exposing session tokens:

```sql
SELECT u.id AS auth_user_id,
       u.email,
       u.email_verified,
       w.company_id,
       c.name AS workspace_name,
       c.status AS workspace_status
FROM account_workspaces AS w
JOIN "user" AS u ON u.id = w.user_id
JOIN companies AS c ON c.id = w.company_id
ORDER BY w.created_at, w.company_id;
```

Use the audited grant utility only for approved platform staff, never to make a
customer an operator. From the repository root, after the workspace build and
migrations are current:

```sh
pnpm build
node --env-file=.env scripts/account-access.mjs grant --user-id '<auth-user-id>' --reason initial_admin
node --env-file=.env scripts/account-access.mjs revoke --user-id '<auth-user-id>' --reason access_removed
```

The command requires `DATABASE_URL` or `DATABASE_URL_FILE` and writes an audit
event. Use an opaque Better Auth user ID and a machine-readable reason; do not
put email addresses or free-form personal data in the reason. Possession of
database credentials is privileged. Never expose this utility through a web
route or customer tool.

## Review and activate a workspace

New account workspaces are created with `companies.status='paused'`,
applications in `draft`, disabled application action controls, and an explicit
zero workspace spending ceiling. Registration does not activate or fund a
workspace.

First review the owner and company mapping with the read-only inventory query
above. Inspect workspace exposure with the supported service CLI:

```sh
node --env-file=.env scripts/workspace-spending.mjs status --company-id '<company-uuid>'
```

The audited workspace-spending command also activates or pauses the company
atomically with the spending-control update. It is the canonical company
lifecycle seam; do not update `companies.status` or spending controls directly.
For company activation without model funding, keep the monthly ceiling at zero:

```sh
node --env-file=.env scripts/workspace-spending.mjs set --company-id '<company-uuid>' --monthly-limit-micros 0 --active true --reason workspace_activation
node --env-file=.env scripts/workspace-spending.mjs status --company-id '<company-uuid>'
```

Use a nonzero ceiling only after specific funding approval. Limits are integer
millionths of USD: `100000000` is USD 100. Do not activate application actions
or alter per-application budgets as part of workspace activation.

Workspace funding and its active admission switch have an audited CLI. Limits
are integer millionths of USD: `100000000` is USD 100. Obtain a specific
approved ceiling; do not copy this example value without approval.

```sh
node --env-file=.env scripts/workspace-spending.mjs set --company-id '<company-uuid>' --monthly-limit-micros '<approved-micros>' --active true --reason pilot_funding
node --env-file=.env scripts/workspace-spending.mjs status --company-id '<company-uuid>'
```

The CLI requires the limit, explicit `--active true|false`, and a
machine-readable `--reason`. Its transaction locks the company, updates
company status and spending controls, and records the audit event.
Funding/activation does not bypass application controls, approvals, capability
policies, or execution gates. No customer billing or payment collection is
implemented.

Application lifecycle is a separate audited operator command. Submit through
the authenticated same-origin Payload route; Payload derives actor identity
from the signed-in staff session and relays through Lantern service auth. Do
not call `/internal/payload/commands` directly or submit an actor identity. For
a reviewed, readiness-valid draft application:

```http
POST /payload-api/lantern/commands
Content-Type: application/json
Idempotency-Key: <new UUID for this logical operation>

{
  "type": "application.lifecycle.transition",
  "applicationId": "<application-uuid>",
  "input": { "action": "activate" }
}
```

The strict command contract accepts `activate`, `pause`, or `archive`; the
application service enforces transition rules and records the audit. Use
`"action": "pause"` for rollback. Keep application controls disabled and
per-application budgets unchanged unless separately approved and tested. Do
not submit `application.controls.update` to enable model/external actions as
part of registration release. Paid execution still requires accepted staged
evidence; these admin controls alone do not prove readiness.

## Roll back public signup or pause a pilot

If signup, mail delivery, origin checks, or staged behavior is uncertain:

1. Set `LANTERN_SIGNUP_ENABLED=false` and restart the service. Preserve the
   original deployment/configuration evidence without copying secret values.
2. For a funded pilot, disable new workspace admissions with the audited CLI
   (retain the currently approved ceiling value):

   ```sh
   node --env-file=.env scripts/workspace-spending.mjs set --company-id '<company-uuid>' --monthly-limit-micros '<current-limit-micros>' --active false --reason operator_pause
   ```

3. The workspace-spending CLI command above also pauses the company. Pause
   active applications through the Payload route with
   `application.lifecycle.transition` and `input.action="pause"`. Do not use
   direct SQL for lifecycle changes or delete rows.

4. Reconcile already-admitted work through its normal run/reservation flows.
   Do not blindly replay an uncertain provider call. Preserve settled costs,
   holds, audit records, and evidence.
5. Review sanitized logs/traces for leaked auth URLs or recipient data and
   follow the incident procedure if any is found.

Turning signup off prevents new registration; it does not revoke existing
sessions, cancel in-flight work, or erase an account.

## Handle export, retention, and account closure manually

There is no automated account deletion, retention scheduler, customer export
command, or privacy-compliance certification. Do not cascade-delete an account,
workspace, application, or user row. In particular, immutable financial,
reservation, audit, and evidence records must not be silently removed.

For an approved closure request, keep a ticket with the request scope and
operator approvals, then follow this order:

1. Stop new paid work: disable workspace admission with the spending CLI and
   pause the company/application using the reviewed operator path.
2. Reconcile every in-flight/ambiguous run, reservation, and provider outcome;
   do not release or replay an uncertain call just to complete closure.
3. Identify records that must remain for financial/audit integrity. Perform
   only a narrowly scoped, operator-reviewed export; review it for credentials,
   tokens, prompts, and other customers' data before transfer. No generic raw
   evidence/memory/provider export is authorized by this runbook.
4. Revoke the account's sessions through Better Auth's supported session
   management flow and revoke application-scoped credentials/connections by
   their canonical service. If the supported flow is unavailable, stop and
   escalate; do not delete session/credential rows directly.
5. Record what was retained, what access was revoked, what remains outstanding,
   and the next review date. Any eventual erasure requires a separately
   reviewed retention/legal policy and implementation; pausing access is not
   erasure or proof of compliance.

## Current boundary

S06 code and local checks establish implementation/test evidence only. A local
SMTP sink, fake inbox, or staged scripted service is not public delivery or
production proof. Public activation, real provider execution, billing/team
features, and self-service integration-secret setup remain separately gated or
deferred. Record actual deployment, real inbox receipt, staged two-owner
results, and external approvals before making stronger readiness claims.
