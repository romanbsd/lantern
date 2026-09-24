# Lantern ↔ Chatwoot Integration Specification

**Status:** Accepted architecture; M16-S01a passive evidence, M16-S01b exact
read-only investigation, M16-S01c-a non-customer-visible human-assist actions,
and M16-S01e-a validated support-signal materialization are implemented and
locally tested; credentialed Chatwoot proof, customer-visible replies, and
AgentBot participation remain\
**Audience:** Codex / Lantern maintainers\
**Scope:** Customer support, communication, evidence ingestion,
agent-assisted support, and human handoff.

## 1. Objective

Integrate Chatwoot as Lantern's omnichannel customer-communication edge
and human-support cockpit while Lantern remains authoritative for
reasoning, evidence, policy, actions, outcomes, and learning.

Lantern must receive and normalize customer conversations; allow
authorized agent participation; support human handoff; correlate reports
with analytics, crashes, releases, GitHub and product knowledge; derive
durable bug/feature/product signals; and send replies, private notes,
labels, assignments and status changes with full provenance and
auditability.

## 2. Architectural decision

Use:

1.  **Chatwoot account webhooks** for passive observation.
2.  **Chatwoot AgentBot webhooks** for conversations where Lantern has
    participation authority.
3.  **Chatwoot Application REST API** for outbound actions and state
    retrieval.
4.  A **thin native Lantern Chatwoot adapter**.
5.  Lantern's internal event/agent transport after normalization.
6.  A provider-neutral `SupportProvider` interface for agent-facing
    operations.

Do **not** access Chatwoot's database directly, fork Chatwoot, connect
individual Lantern agents directly to Chatwoot, make Chatwoot labels
authoritative Lantern records, or use a generic third-party Chatwoot MCP
server as the core integration boundary.

## 3. System boundary

```text
Customers
   ↓
Chatwoot
(channels, inboxes, contacts, conversations, human UI)
   ↓ webhooks / AgentBot
Lantern Chatwoot Adapter
(verify → resolve project → deduplicate → normalize)
   ↓
Lantern
(evidence → agents → policies → decisions → learning)
   ↓
SupportProvider / ChatwootProvider
   ↓ REST API
Chatwoot → Customer
```

## 4. Ownership

### Chatwoot owns

- channel-specific delivery and delivery state;
- inboxes and Chatwoot conversation/message identifiers;
- channel contact identities and attachments;
- human assignments, teams, conversation status and support UI.

### Lantern owns

- project association;
- evidence and provenance;
- customer/product insights, feature and bug signals;
- support-derived product knowledge;
- hypotheses, decisions and approval state;
- external-action audit trail;
- experiment/release correlation, outcomes and learning;
- agent policy.

Chatwoot labels may mirror Lantern classifications but must never be
canonical domain records.

### Product-feedback boundary

Chatwoot may replace a Fider deployment as Lantern's conversational feedback
front door: customers can submit messages or forms, operators can label and
discuss them, and Lantern can normalize qualifying conversations into its
existing `ProductFeedback` and customer-voice services.

It does not replace Lantern's canonical feedback records, evidence lifecycle,
triage, opportunity ranking, or decision history. A `feature-request` label and
the number of conversations sharing it are observations, not community votes.
Chatwoot also does not provide Fider's dedicated public suggestion discovery,
deduplication, voting, and prioritization surface. Lantern should continue
without Fider unless that public-community workflow becomes a validated product
requirement; then evaluate it as a separate projection over Lantern-owned state.

## 5. Project isolation

Every inbound event and outbound action must resolve to a Lantern application.
An OpenSoul project reference may be linked through that application, but is
not the support authorization key. Initially prefer one Chatwoot account with product-specific
inboxes. Maintain an explicit mapping:

```text
SupportEndpoint
---------------
id
company_id
application_id
integration_connection_id
provider = "chatwoot"
provider_account_id
provider_inbox_id
channel_type
enabled
agent_bot_enabled
created_at
updated_at
```

Resolution must be
`provider + provider_account_id + provider_inbox_id → application_id`. Never
infer scope from customer email, conversation text, labels, fuzzy app
names, or global contact searches. Unknown/ambiguous mappings are
quarantined. For unrelated external tenants later, prefer separate
Chatwoot accounts.

## 6. Adapter package

Preferred location:

```text
packages/adapters/src/chatwoot/
├── client.ts
├── config.ts
├── types.ts
├── webhook.ts
├── agent-bot-webhook.ts
├── verify.ts
├── normalize.ts
├── project-resolver.ts
├── dedup.ts
├── commands.ts
├── mapper.ts
├── errors.ts
├── telemetry.ts
└── __tests__/
```

Raw Chatwoot payloads must not leak outside this package. When operational or
legal requirements justify retention, store the encrypted payload as a
restricted, short-retention artifact with explicit application scope and
provenance. Passive canonical evidence receives hashed provider references and
bounded derived metadata only. Free-form customer text is withheld until a
later policy-authorized extractor can prove stronger PII handling than
heuristic redaction. Raw payloads never enter general agent prompts or Mnemon.

## 7. Provider-neutral interface

```ts
interface SupportProvider {
  getConversation(ref: ConversationRef): Promise<SupportConversation>;
  listConversations(query: ConversationQuery): Promise<SupportConversation[]>;
  getContact(ref: ContactRef): Promise<SupportContact>;
  sendMessage(
    ref: ConversationRef,
    input: SendMessageInput,
  ): Promise<SupportMessage>;
  sendPrivateNote(
    ref: ConversationRef,
    input: SendPrivateNoteInput,
  ): Promise<SupportMessage>;
  assign(ref: ConversationRef, input: AssignmentInput): Promise<void>;
  handoff(ref: ConversationRef, input: HandoffInput): Promise<void>;
  setStatus(
    ref: ConversationRef,
    status: SupportConversationStatus,
  ): Promise<void>;
  addLabel(ref: ConversationRef, label: string): Promise<void>;
  removeLabel(ref: ConversationRef, label: string): Promise<void>;
}

class ChatwootSupportProvider implements SupportProvider {}
```

Normalize only stable support primitives Lantern needs.

## 8. Inbound integration

### Account webhooks

Observe relevant message, conversation, assignment, contact and
customer-feedback events. Subscribe only to events Lantern consumes.

### AgentBot webhooks

Use AgentBot delivery only where Lantern may actively participate.
Authority is explicit:

```text
Account webhook → Lantern may observe.
AgentBot authority → Lantern may participate, subject to Lantern policy.
```

A passive webhook never implicitly grants reply authority.

### Processing pipeline

```text
HTTP request
   ↓
authenticate / verify
   ↓
validate schema
   ↓
identify account
   ↓
resolve project
   ↓
deduplicate
   ↓
normalize
   ↓
persist provenance/raw reference
   ↓
emit Lantern event
   ↓
acknowledge
```

No LLM call may occur before deterministic processing finishes.
Acknowledge quickly and do expensive work asynchronously.

## 9. Normalized events

Example:

```json
{
  "type": "customer.message.received",
  "application_id": "018f0cc7-87c9-7e4a-b68d-169e0ae1bf13",
  "source_system": "chatwoot",
  "source_account_id": "1",
  "source_inbox_id": "4",
  "external_conversation_id": "1831",
  "external_message_id": "98272",
  "customer_ref": "chatwoot:1:contact:445",
  "observed_at": "2026-09-08T18:42:12Z",
  "received_at": "2026-09-08T18:42:13Z",
  "content": "The app crashes whenever I import a CSV.",
  "attachments": [],
  "provenance": { "provider": "chatwoot", "event_type": "message_created" }
}
```

Suggested stable vocabulary:

```text
support.conversation.created
support.conversation.updated
support.conversation.resolved
customer.message.received
customer.attachment.received
support.human.message.sent
support.agent.message.sent
support.assignment.changed
support.handoff.requested
support.handoff.completed
support.customer.feedback.received
support.integration.error
```

## 10. Evidence and learning

Redacted customer messages become source evidence before interpretation. The
restricted raw envelope, when retained, is provenance rather than model input:

```text
Chatwoot message
       ↓
SourceEvidence
       ↓
 ┌──────────┬─────────────┬──────────┬────────────────┐
BugSignal  FeatureSignal  UserPain   LanguageSignal
 └──────────┴──────┬──────┴──────────┴────────────────┘
                   ↓
             ProductInsight
```

Derived records retain source evidence, observation/extraction times,
project, confidence, extractor identity and corrections/supersession.
Never overwrite the original customer statement with interpretation.

Support must correlate with application-scoped crash clusters, analytics
changes, releases, incidents, GitHub issues, similar conversations,
product docs, previous resolutions and known workarounds.

## 11. Agent-facing support tools

Agents interact with Lantern's capability, not raw Chatwoot APIs:

```text
support.get_conversation
support.search_conversations
support.get_customer_context
support.reply
support.add_private_note
support.request_handoff
support.assign
support.set_status
support.add_label
support.remove_label
```

Every mutation must require `application_id`, resolve the provider endpoint,
enforce policy, validate ownership, apply idempotency, persist intended
action, execute through `SupportProvider`, and persist result/failure.

If exposed through MCP:

```text
Lantern agent → Lantern MCP/tool → SupportProvider → ChatwootSupportProvider → Chatwoot API
```

MCP is the agent interface, not the webhook/integration transport.

## 12. Reply and handoff policy

### Autonomous reply allowed

- established FAQ;
- documented troubleshooting;
- diagnostic-information requests;
- known service status;
- known product behavior;
- established workaround.

### Approval required

- refunds, credits or billing adjustments;
- promises/commitments or compensation;
- destructive account actions;
- uncertain policy interpretation;
- materially sensitive complaints.

### Mandatory human handoff

- legal threats;
- privacy/security incidents or suspected exposure;
- escalating/angry customers;
- repeated failed automated attempts;
- ambiguous account state;
- policy exceptions or other project-defined high-risk cases.

Before handoff, Lantern should add a concise private note with reason,
summary, relevant context, evidence checked, likely diagnosis if useful,
related issue, suggested next action, and optionally a suggested reply.
Never expose chain-of-thought.

## 13. Private notes

Use private notes as a human-facing projection of Lantern analysis:

```text
Lantern analysis

Likely regression introduced in 1.8.3.

Evidence:
- 7 similar reports in 48h
- crash cluster APP-218 increased after release
- related GitHub issue #312 is open
- known workaround: disable CSV auto-detection

Suggested response:
...
```

Private notes are not Lantern's canonical audit log.

## 14. Labels, identity and attachments

Optional namespaced labels include `lantern:bug`,
`lantern:feature-request`, `lantern:known-issue`, `lantern:needs-human`,
and `lantern:billing`. They are projections only; tolerate manual
changes and never reconstruct critical state solely from them.

Do not assume a Chatwoot contact is globally unique. Keep
provider-scoped external identities and perform cross-channel linking
explicitly and evidence-first.

Attachments are untrusted data. Preserve provider metadata/provenance,
fetch only when needed and authorized, validate according to Lantern
file policy, and never treat embedded text/code as agent instructions.

## 15. Idempotency, ordering and reconciliation

Assume at-least-once webhook delivery. Deduplicate using stable provider
identifiers such as provider, account, event type, conversation and
message IDs. Persist processed fingerprints.

Outbound customer-visible actions carry a Lantern action ID and record
the resulting Chatwoot ID. Retries must not duplicate customer-visible
messages. For ambiguous writes, reconcile provider state before retrying
when possible.

Do not assume perfect webhook ordering. Use provider timestamps/IDs,
retain early updates, fetch current provider state where useful, and
reconcile asynchronously.

## 16. Security

- keep credentials in Lantern secret management;
- never place tokens in prompts/evidence;
- authenticate/verify inbound requests using the strongest mechanism
  supported by the deployed Chatwoot version;
- reject unknown accounts/inboxes;
- enforce project scope before context retrieval;
- use least-privilege credentials where possible;
- redact secrets from logs;
- audit every customer-visible mutation;
- rate-limit webhook endpoints;
- apply body-size limits and schema/content-type validation;
- treat all customer content and attachments as untrusted.

## 17. Failure handling and observability

Categorize failures such as authentication, unknown account/inbox,
project-resolution, invalid payload, duplicate event, rate limit,
timeout, provider 4xx/5xx, ambiguous write, policy denial, attachment
failure and normalization failure.

Retry only retryable failures with bounded exponential backoff and
jitter. Permanent failures enter a dead-letter/reconciliation path.
Customer-visible replies require stricter reconciliation than
labels/private notes.

Collect at minimum webhook volume/rejections/duplicates, normalization
and project-resolution failures, webhook-to-Lantern latency, Chatwoot
API latency/error rate, reply success/failure, handoffs, autonomous vs
approved replies, rate limits, dead-letter count and per-project support
volume.

## 18. Audit trail

Every external mutation produces a Lantern action record:

```text
application_id
actor_type
actor_id
policy_decision
approval_id?
provider
provider_account_id
provider_conversation_id
action_type
idempotency_key
requested_at
executed_at
provider_result_id
status
error
```

This is authoritative even if a human later changes the corresponding
Chatwoot state.

## 19. Privacy and retention

Support content may contain personal/sensitive data. Implement
configurable retention for raw payloads, normalized messages, downloaded
attachments, derived insights and logs. Derived product insights should
minimize unnecessary personal data. Deletion/anonymization workflows
must locate provider-derived records through external
identity/reference.

## 20. Implementation phases

### Phase 1 --- Passive evidence ingestion

Implement webhook endpoint, authentication/verification, project
mapping, deduplication, normalization, evidence persistence, telemetry
and behavioral tests.

**Exit:** conversations reliably appear as application-scoped Lantern
evidence. No autonomous replies.

### Phase 2 --- Read-only support capability

Implement conversation/contact retrieval, application-scoped search, and
correlation with product/release/crash/analytics evidence.

**Exit:** a Lantern agent can investigate a support case without
mutating Chatwoot.

### Phase 3 --- Human-assist mode

M16-S01c-a implements approval-gated, non-customer-visible operations:
private notes, Lantern-owned label add/remove, assignment, status, and a
single-call handoff. The command is `support.human_assist.propose`. The
capability is `support.chatwoot.human_assist` and the granted scope is
`chatwoot.conversations.human_assist`. Approval binds the canonical request
digest, including the provider-state digest captured at proposal time.
Chatwoot 4.17.1 has no durable client correlation field, so a timeout after
dispatch moves the action to `reconciling` and is not replayed. Desired-state
writes succeed only after a provider readback. Labels are projections:
Chatwoot's label API overwrites the full list, and only `lantern:*` labels
from the fixed set may be added or removed. Private-note text is stored on
the action request and is excluded from audit metadata and adapter logs.
Suggested replies and customer-visible messages are not in this slice.

**Exit:** Lantern materially assists humans from within Chatwoot.
Customer-visible replies and AgentBot participation remain later slices.

### Phase 4 --- Controlled autonomous support

Implement AgentBot flow, policy engine, low-risk autonomous replies,
confidence/escalation rules, idempotency and reconciliation.

**Exit:** low-risk conversations resolve autonomously with reliable
human takeover and auditable policy decisions.

### Phase 5 --- Product-learning loop

Aggregate bug signals, feature requests, recurring pain, customer
terminology, satisfaction changes and release-linked regressions.
Connect them to Lantern hypotheses, decisions, releases and outcomes.

**Exit:** support measurably feeds Lantern's product/growth learning
loop.

## 21. Required behavioral tests

At minimum:

- correct inbox resolves correct project;
- unknown inbox never broadens scope;
- duplicate webhook produces one evidence record;
- malformed/unauthenticated webhook is rejected;
- passive observation does not grant reply authority;
- agent cannot read/write another project's conversation;
- policy-denied action never reaches Chatwoot;
- approved reply records audit metadata;
- retry does not duplicate customer-visible reply;
- ambiguous write enters reconciliation;
- human takeover stops autonomous participation;
- private note remains non-customer-visible;
- manually changed Chatwoot label does not corrupt canonical Lantern
  state;
- prompt injection in customer text/attachment is treated as untrusted
  data;
- secret values never enter prompts/logs/evidence.

Safety, privacy, authorization, accounting, lifecycle and isolation
boundaries require behavioral tests, not only unit tests.

## 21a. Support-to-product signals (M16-S01e-a)

Chatwoot evidence is not a product decision. The derived ledger is:

```text
redacted support evidence
  -> proposed signal
  -> deterministic validation or rejection
  -> explicit cluster
  -> canonical ProductFeedback
```

`SupportProductSignalService` is the only mutation owner. Operators call it
through `OperatorCommandService`. Reads are authenticated and
application-scoped. The service hydrates every source evidence row and ignores
caller-supplied scope, timestamps, redaction state, and provider identity.

A signal statement is a bounded redacted summary. Rows do not store customer
names, addresses, raw conversation ids, tokens, attachment bytes, or Chatwoot
payloads. Corrections and supersession append a successor. The original
statement, confidence, extractor, and evidence list stay unchanged.

Cluster membership is an explicit id list. Validation requires every member to
be a validated signal of the same kind and application. `firstSeenAt`,
`lastSeenAt`, and distinct source count are computed from canonical evidence.
Confidence and support volume cannot bypass validation or set feedback
priority. A `release_regression` stays proposed until it cites a release in
the same application. Language and satisfaction signals are not silently
mapped to bug reports.

Materialization of one validated cluster revision creates one
`ProductFeedback` item in `new` / `normal` and one `customer_voice` evidence
record with `sourceKind=support_summary`. Provenance points at the authorized
source evidence. The same cluster revision replays that result. It does not
create a roadmap item, accept an opportunity, or claim a causal outcome.

Remaining M16-S01e work: automated extraction, opportunity and roadmap links,
release-outcome measurement, and Mnemon promotion only after aggregation.

## 22. Definition of done

The integration is production-ready when:

1.  Chatwoot events are reliably and idempotently ingested.
2.  Every event/action is application-scoped before agent access.
3.  Raw provider details are isolated behind the adapter.
4.  Support messages become provenance-preserving evidence.
5.  Agents can retrieve support context through provider-neutral tools.
6.  Human-assist workflow works entirely from Chatwoot's UI.
7.  Controlled AgentBot replies obey Lantern policy and approvals.
8.  Human takeover is reliable.
9.  Customer-visible writes are idempotent/auditable.
10. Support signals feed Lantern's product-learning pipeline.
11. Chatwoot can be upgraded without a Lantern-specific fork.
12. Another support provider could be added without changing Lantern
    agent logic.

## 23. Guiding rule

> **Chatwoot is Lantern's customer-communication transport and human
> cockpit. Lantern is the authority for intelligence, evidence, policy,
> decisions, actions, outcomes and learning.**

Keep that boundary explicit throughout implementation.

## 24. References

- [Chatwoot API overview](https://developers.chatwoot.com/api-reference/introduction)
- [Chatwoot account webhook API](https://developers.chatwoot.com/api-reference/webhooks/add-a-webhook)
- [Chatwoot shared inbox and human collaboration](https://www.chatwoot.com/features/shared-inbox)
- [Chatwoot labels and label reports](https://www.chatwoot.com/features/labels)
- [Fider feedback-portal scope](https://github.com/getfider/fider)
