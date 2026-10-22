# SaaS MVP: private workspaces, owned applications and accounted usage

## Decisions and scope

The customer-facing product must let a person register, receive one private
workspace and add several applications. The workspace is the existing canonical
`companies.id`, not a new competing tenant identifier. Applications remain the
unit of product policy, evidence, credentials and execution; a company is also
the customer authorization and aggregate spending boundary.

Confirmed decisions:

- One private workspace per registration. Team invitations, shared memberships
  and workspace switching are deferred.
- Lantern supplies model-provider credentials. Customers never receive those
  keys or authority to choose arbitrary prices, runtimes or provider endpoints.
- Record token usage and monetary cost by workspace and application. Billing,
  invoices, subscriptions, payment collection and guided onboarding are deferred.
- Minimal signup, sign-in and application creation are required functionality,
  not the deferred guided onboarding wizard.
- Use the existing Better Auth password/session implementation. Keep Payload
  staff authentication separate; customer registration is not Payload admin
  enrollment. Do not write password hashing, session cookies or a token service.
- Reuse PostgreSQL, existing pools, worker infrastructure and the Next/Payload
  deployment. No tenant-specific processes, databases or new frontend framework.

Local task epic: **#205**. IDs below identify bounded implementation slices, not
mutable status. The canonical local board owns status, claims and evidence.

## Starting gaps verified before S01

At planning, `packages/server/src/http.ts` treats a resolved session as an operator.
`createApp` supplies `resolveSession` for ordinary Better Auth sessions. That is
appropriate only for a trusted internal installation, not public registration.
Payload pages separately call Payload auth and use unrestricted staff stores.

`PostgresApplicationStore.create` currently inserts an application without an
explicit company ID, while list reads are global. Application scoping and a
company column alone do not provide customer isolation. Those staff APIs must
not be reused as customer APIs merely by hiding navigation or sending a tenant
header. Existing Eve usage and budget reservations are useful foundations, not
proof of complete customer token attribution or aggregate workspace admission.

## Authority and seams

| Surface                    | Identity and authority                                              | Data access                                                                        |
| -------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Customer account/workspace | Better Auth session; canonical workspace ownership                  | Explicit customer API/application-service methods scoped by server-derived company |
| Staff operator API         | Better Auth session plus fresh database platform-operator grant     | Existing privileged control plane                                                  |
| Payload staff UI/relay     | Existing Payload staff identity and authenticated service channel   | Existing staff views and exact command services; not a customer proxy              |
| Workers and tools          | Trusted service identity plus fixed company/application/run context | Revalidate canonical ownership, connections, policy and both budget scopes         |

The server derives company ownership from authenticated account records. Never
trust a browser-supplied `companyId`, `userId`, role, account header or app UUID as
authorization. Tenant routes may return a non-disclosing not-found response for
foreign resources; denied requests must not perform provider calls or mutations.
The same rule applies to nested IDs, jobs, evidence, assets, downloads, memory,
exports, connections, approvals, aggregate counts and asynchronous work.
No automatic cross-customer memory sharing is permitted, including abstract
patterns. Public reviewed skills can be shared; customer-derived learning needs
separate future consent and promotion policy, not a dropped company filter.

Keep customer commands explicit. Do not expose the generic staff command relay,
fleet configuration, arbitrary MCP methods, global analytics or database-backed
Payload collections to customer identities. Reuse canonical mutation services,
not duplicated business validation in a new portal.

## Delivery slices

### SaaS-S01 / #206 — account, workspace and staff-access boundary

Exact implementation specification:
[saas-s01-account-workspace-boundary.md](saas-s01-account-workspace-boundary.md).

Add canonical private-workspace ownership, idempotent same-account provisioning,
and fresh database-backed staff grants. A new Better Auth account is not a
platform operator. Provide an audited local grant/revoke utility; no first-user
promotion, email allowlist or customer-writable role field. Existing Better Auth
API operators require explicit grants after migration; Payload staff auth remains
separate. Add authenticated current-workspace read/provision APIs. New customer
companies start paused; activation remains a later, governed operation. Do not activate
public registration or customer execution as part of this slice.

Exit: actual Better Auth HTTP + PostgreSQL tests establish registration does not
grant global access, concurrent provisioning creates one private workspace,
accounts cannot select another company, and revocation takes effect with an
already-issued session. This is a backend foundation, not a working SaaS portal.

### SaaS-S02 / #207 — minimal registration and owned application management

Depends on S01. Build signup/sign-in and workspace/application pages in the
existing Next app, using Better Auth's supported APIs. Keep them outside Payload
staff enrollment. Handle an interrupted signup-to-provision sequence by retrying
the idempotent workspace provision command; do not make a GET mutate state.

Refactor shared application creation to accept explicit trusted company context.
Customer list/get/create/configuration methods must apply ownership in SQL and
the authoritative service. Retain staff use through an explicit staff context,
not a missing-scope fallback. Use duplicate-friendly display names and unique
server-generated internal slugs; UUID routes remain canonical. Tenant-local
vanity slugs wait until Payload content relations use canonical IDs. Preserve global host/domain
conflict checks and require domain ownership before activating hosted content.

Customer-created applications start as drafts with all execution/publication
controls disabled and a zero funded model allowance. Customers cannot increase a
workspace ceiling or enable unsupported commands. Declared store identifiers are
not proof of permission to mutate those store accounts.
Customer-writable configuration must be an explicit product-data allowlist, not
the unrestricted staff configuration schema. Reject server environment secret
references, runtime paths, MCP URLs, model-price overrides and host activation.

Exit: two real sessions can each create/list/configure their own apps, including
the same display name; every foreign app/child ID and spoofed company/role is
refused. No source change or redeployment is needed to add another application.
No billed execution is enabled yet. Freeze exact owned paths before promotion.

### SaaS-S03 / #208 — canonical token and cost usage

Depends on S02. Exact bounded specification:
[model usage accounting](saas-s03-model-usage-accounting.md). The current owned
model dispatch is EveHost; the older direct OpenAI executor no longer exists.
Extend existing accounting, not a second monetary ledger. Persist immutable
normalized step/cumulative observations with canonical company/application/run,
session/cursor identity, model/pricing context and provenance, atomically with
the existing binding checkpoint. Do not invent provider attempts hidden by Eve.

Keep input/output tokens and provider-specific cached/reasoning breakdowns where
reported. State whether each figure is SDK-reported, estimated, unknown or
unsupported; never turn omitted usage into observed zero. Do not double-count
reasoning/cache tokens already included in a provider's input/output total.
Store integer quantities safely and monetary values as integer micros. Retain
the pre-call estimate when actual usage is missing, with its estimate label.

Unique observable event identity prevents replayed SSE events, callbacks, result
recovery or settlement retries from double-counting. Snapshot totals replace
earlier steps, never add to them. Opaque SDK HTTP retries are not separately
measured requests. Preserve
completed output/cost when cancellation arrives in flight. Corrections are
additive; never rewrite the historical workspace attribution if ownership changes.
Opaque third-party tool usage is explicitly unknown, not invented token data.

Start with lifetime run token totals; cumulative sessions cannot safely be split
into monthly token deltas. Fixed UTC spending admission belongs to S04.

Exit: actual production-path tests reconcile usage to the existing cost ledger
across Eve events, cancellation, recovery and missing usage. Scoped
customer summaries expose only their own counts/costs, not prompts, provider
bodies, keys or other tenants' activity. No invoicing or payment code.

### SaaS-S04 / #209 — aggregate managed-model spending admission

Exact bounded specification and trusted-host operations:
[workspace spending admission](saas-s04-workspace-spending.md).

Depends on S03. Introduce server-controlled workspace ceilings, initially zero,
and enforce both workspace and application limits before each billed dispatch.
One customer's multiple apps, jobs and tool calls must not bypass a shared cap.
Reuse the canonical reserve/settle/release lifecycle; do not maintain a competing
monetary ledger or perform a read-then-dispatch check outside its transaction.

Specify lock order (company before application, deterministic IDs), reservation
identity, in-flight amounts, period boundaries and limit-change semantics before
implementation. A timezone/config change cannot reset spent money. Changing a
customer app cap cannot grant more workspace credit. Suspension blocks new work;
completed provider outcomes still settle. Actual costs above estimates are
recorded truthfully and block/alert on further dispatch, not discarded to make a
budget look compliant. No automatic replay of an ambiguous paid invocation.

Exit: real PostgreSQL concurrent multi-app reservations, retries, late usage,
actual-cost overruns, revocation and period rollover prove the financial
invariants. Customer paid execution stays disabled until this gate is accepted.
Sol owns this financial design and must freeze a bounded spec before todo.

### SaaS-S05 / #210 — customer dashboard and governed execution

Exact specification: [private research workspace](saas-s05-customer-research-workspace.md).

Depends on S02–S04. Expose owned apps, jobs, usage and remaining limits through
bounded tenant projections. Allow only reviewed customer command types and
allowlisted scoped integrations. Use existing canonical services and workers;
do not proxy arbitrary staff commands or accept customer worker paths, shared
provider secrets, price overrides or cross-company memory grants.

Self-service integration-secret onboarding is deferred in this MVP: customers
cannot submit server `secretRef`/environment names or upload arbitrary connector
configuration. Staff may provision reviewed, application-scoped connections
manually. Customer execution can use only connections explicitly authorized for
its workspace/application. A future credential-onboarding slice must provide a
tenant-bound vault/purpose/rotation seam before exposing those mutations; a UI
field pointing at a shared server environment variable is not such a seam.

Authorize every read/write and queued dispatch against canonical current state,
not a stale ownership claim in a cookie/job. Bind workers, artifacts, provider
connections and usage to the exact company/application/run. Revoke new work on
workspace suspension without losing paid results. Keep existing exact approval,
kill switches, provider reconciliation and ambiguous-retry behavior intact.

Exit: customer UI → scoped command → queued worker → accounted result works for
two tenants; sibling/foreign IDs cannot leak or mutate anything through API,
downloads, exports, memory or replay. One tenant cannot alter another's fleet or
connections. No live provider effect is implied by local fixture proofs.

### SaaS-S06 / #211 — public registration and release acceptance

Implementation contract: [verified accounts and local release gate](saas-s06-registration-release-gate.md).

Depends on S05. Exercise the full two-customer path with real auth cookies and
rendered customer pages. Include signup interruption, duplicate submissions,
password recovery/session revocation using Better Auth, email verification,
origin/CSRF checks, rate/resource limits, storage bounds and an inventory of
privileged staff accounts. Email delivery must be configured and verified before
relying on it; otherwise public signup stays closed.

Define retention, export, account closure and deletion behavior before launch.
Deleting an account must not silently cascade away spending/audit evidence or
leave active jobs and credentials. Do not present manual retention handling as
automatic privacy compliance. Run hostile tenant isolation across every exposed
customer surface and all billing-relevant dispatch paths.

Exit: reviewed, built, real-PostgreSQL and staged end-to-end evidence cover
registration → private workspace → app creation → bounded model execution →
correct usage → cross-tenant refusal. Credentialed provider checks and public
deployment require separate explicit authority. Tested is not production-proven.

## Deferred work and honest readiness

No Stripe/payment abstraction, subscription state machine, invoices, guided
wizard, team invites, SSO, BYOK, reseller model or per-tenant deployment belongs
in this MVP unless a later bounded spec justifies it. Owner-only mappings should
be straightforward to extend to memberships later, without designing teams now.

Existing app-lifecycle capabilities remain valuable but do not make this a safe
public SaaS. Track these six SaaS exits separately from existing lifecycle and
production gates; do not invent a new whole-project percentage or close an epic
because its schema/helpers exist. Registration may be implemented while public
signup and customer billed execution remain deliberately disabled.

## Library references

Use installed-version APIs and verify behaviour against local production paths.
Better Auth owns [database-backed identity](https://www.better-auth.com/docs/concepts/database)
and [session management](https://www.better-auth.com/docs/concepts/session-management).
Neither an authentication library nor its session cache replaces Lantern's
current database authorization and tenant-scoped domain services.
