# SaaS S06: verified accounts, recovery and a local release gate

Depends on accepted S05. This slice completes the bounded SaaS MVP, not billing,
team management, live activation, regulatory certification or production proof.
Public signup stays closed by default. Deployment and real SMTP/model delivery
need separate authority and evidence.

## Outcome and existing tools

An owner can register, verify their email, sign in, manage their applications,
recover a password and revoke sessions. Two customers can exercise the compiled
portal and accounted research without crossing workspace boundaries. Operators
have explicit activation, retention/export/closure and staff-inventory instructions.

Reuse installed Better Auth 1.7.12 for tokens, password hashing/validation,
verification, recovery, session revocation, redirect validation and CSRF. Enable
Drizzle transactions explicitly. Do not implement authentication primitives.
The [official email/password documentation](https://better-auth.com/docs/authentication/email-password)
documents verification callbacks, reset callbacks and `revokeSessionsOnPasswordReset`;
verify installed types/source when the website differs. Explicitly keep origin
and CSRF checks enabled, including tests: Better Auth otherwise changes its default
origin behavior in test mode. Never enable its automatic user-deletion endpoint.

Use Nodemailer 10.2.1 (published Node >=20, bundled types) as the SMTP adapter.
SMTP Server 3.21.0 and Mailparser 3.12.3 have bundled types and are test-only
dependencies. These were the current published versions on 2026-10-22; use newer
compatible releases if they change before installation. No fork or new runtime
service is needed. Follow [Nodemailer's SMTP reference](https://nodemailer.com/smtp).
Its `verify()` checks connectivity/authentication/TLS, not sender acceptance or
delivery to a recipient; never present it as an inbox-delivery certificate.

## Mail and authentication contract

Add a small `AuthEmailSender` port with `send({purpose, userId, to, url})`, where
purpose is `verification` or `password_reset`. Only Better Auth invokes it; it is
not a public arbitrary-email capability. The production SMTP implementation owns
bounded concurrent sends, finite network timeouts and shutdown of pending work.
Use Better Auth's supported background-task handler, not uncaught fire-and-forget
promises. A provider failure is logged safely and leaves verification incomplete;
the user can request a fresh email. No automatic uncertain-send retry or outbox
framework belongs in this MVP.

Platform environment: `LANTERN_AUTH_SMTP_URL` (including existing `_FILE` secret
support) and `LANTERN_AUTH_EMAIL_FROM` (one validated mailbox). Both or neither
must be supplied. Reject SMTP URL query/fragment overrides. Production requires
SMTPS or mandatory STARTTLS with certificate checking; never accept insecure TLS
options from the URL. Disable file/URL attachment access and SMTP debug/body logs.
Development plaintext is limited to loopback fixtures, never public hosts.

`LANTERN_SIGNUP_ENABLED=true` requires configured mail and email verification;
contradictory/missing configuration fails startup. A configured mail sender also
enables recovery and verification for existing accounts. Closed trusted-operator
mode with signup disabled and no mail preserves existing operator access; it is
not public registration. Public mode also rejects previously issued unverified
sessions at the shared `resolveSession` boundary. All transports continue deriving
identity from Better Auth and current canonical ownership/grants.

Verification sends on signup and supports resend. Do not provision a workspace
until an actual verified session exists. A successful registration response may
have no session and must not be interpreted as authentication. Require explicit
sign-in after verification. Password reset revokes all old sessions; explicit
revoke-all-sessions is available through Better Auth too. Invalid/expired/reused
tokens and unsafe callback origins must be rejected by the framework. No session
or workspace should be invented by the client after an uncertain response.

Expose only a strict versioned read-only auth-capabilities DTO at
`GET /api/account/auth-capabilities`: registration enabled, verification required
and recovery enabled, derived from the actual auth configuration. It is display
metadata, never authority or mail-health proof. No SMTP details or secrets escape.
An absent auth runtime is explicitly unavailable, not silently ready.

Operational/audit logs must not contain recipient mailboxes, passwords, reset or
verification tokens/URLs, raw SMTP replies or message contents. Log purpose,
opaque user ID, stable event/reason codes and safe normalized errors. Check API
logs/traces, native and Docker nginx access/error logs, and Referer handling:
tokens may occur in auth paths as well as query strings. Unsupported malformed
auth paths must not defeat token redaction. Keep existing provider-ID redaction.

## Customer UI and privacy boundaries

Use the current portal, adding verification/resend, forgot/reset password and
session revocation forms. A small auth-form component is justified to keep the
workspace/application controller focused. Preserve existing application creation,
research idempotency and manual activity refresh; no guided onboarding wizard.
Reset-token UI must remove the token from the address bar after consumption and
must not embed remote resources or leak it in navigation/referrers.

Clear all private workspace/application data, pending create identity and frozen
payload, product-summary inputs and private notices on actual sign-out or session
loss. Guard root workspace/application fetches with a scope generation, not only
the S05 activity child. Late results from account A must never repopulate account
B. Test this with delayed responses and otherwise valid sign-in/app fixtures.
Display verification and generic recovery outcomes without exposing whether an
email address is registered. No customer funding, staff, fleet, secrets, publishing
or arbitrary command controls are added.

## Adverse cases and evidence

| Case                                                | Required independent assertion                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Signup without configured mail                      | Startup/creation refused; no unverified public session                             |
| New and previously issued unverified identities     | No customer workspace/app access until verified                                    |
| Invalid/reused verification/reset token             | Intended token refusal; no unrelated precondition failure                          |
| Password reset/revoke-all                           | Old cookies/password fail, new password works; other owner unaffected              |
| Reset transaction failure                           | No partial password/session/token transition where framework supports transactions |
| Malicious origins/callbacks, forged account headers | No identity change, mail exfiltration or customer mutation                         |
| Mail rejection/outage/overload                      | Explicit safe failure, bounded work and no leaked message/token                    |
| Duplicate signup/recovery                           | Generic response without account enumeration or duplicate workspace                |
| Two owners and several applications                 | Own CRUD, prompts/results/usage only; hostile identifiers refused                  |
| Sign-out then new account, delayed reads            | No stale records, form payloads or request identities cross accounts               |
| Auth tokens in normal/malformed paths and Referer   | Absent from operational/edge logs and telemetry                                    |
| Missing/paused budgets and controls                 | Existing deterministic refusals and truthful late settlement unchanged             |

Use actual Better Auth cookies, existing PostgreSQL pools, actual SMTP transport
to a local sink, canonical queues and scripted Eve responses. Assert resulting
domain state and side effects. Existing S01–S05 tests remain valuable: adapt their
signup fixtures to actual verification, not an insecure production bypass. Add
meaningful deterministic boundary tests where needed; preserve coverage thresholds
with margin (S05 function coverage was only 85.02%).

Extend the existing disposable `ubuntu:latest` VPS rehearsal: PostgreSQL, Lantern,
worker, Payload and RunWisp remain processes on one systemd host. A test-only local
SMTP sink and TLS reverse proxy can provide real registration/recovery; generated
fixture certificates/credentials never enter production configuration. Expose only
loopback host ports. Use a distinct localhost fixture hostname to avoid overwriting
ordinary localhost cookies. Scripted Eve is a replaceable external dependency,
not a fake monetary ledger or a second fleet authority. No live provider requests.
Keep that scripted-provider execution in the existing isolated PostgreSQL queue
integration suite. The Ubuntu drill verifies the compiled HTTPS portal, actual
SMTP/TLS registration/recovery, two-owner isolation and initially paused research
admission; it must not activate the real Eve fleet with fake provider credentials.
These complementary checks must be reported separately, not as a single rendered
browser-to-live-model proof.
Exercise the rendered compiled customer portal, preserve concise proof artifacts,
and clean up only the unique disposable fixture created by the drill.

## Operational release boundary

Document a pre-public checklist: real mail receipt verified, domain/TLS/origin
configuration checked, privileged staff-grant inventory reviewed, safe workspace
activation/funding performed explicitly, rollback/backup readiness and staged
two-tenant acceptance retained. A health check is not this checklist.

Define the MVP's manual retention/export/closure/deletion process honestly.
Closure must stop new paid work, reconcile in-flight work and preserve financial
and audit evidence before revoking access/credentials. Automatic account deletion
stays disabled. Explain which data is retained and which fulfillment steps need an
operator; do not claim automated privacy compliance or that pausing equals erasure.
Do not expose broad raw evidence/memory/provider/credential exports to customers.

Exact paths and limits are frozen in the task manifest before implementation.
Contracts/auth/mail/config/composition precede UI and staged consumers. No unrelated
dependency upgrades or refactors. Dependency changes require workspace lint before
independent committed-range review. Run focused adverse cases, primary independent
review, canonical build → serialized PostgreSQL → quality, and the local staged
drill. Commit each coherent slice, retain proof, integrate cleanly and remove or
explicitly retain active worktrees. Close the SaaS epic only against its actual
exits; distinguish implemented, locally tested and production-proven.
