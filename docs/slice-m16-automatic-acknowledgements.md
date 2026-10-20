# Automatic website-chat acknowledgements

## Outcome and non-goals

Automatically acknowledge an eligible incoming website-chat message once, under
an explicitly enabled application/endpoint policy. No human approval per message,
LLM-generated answer, medical/product advice, marketing consent inference, other
channel, new dependency, provider activation or live write in development.

Use the existing external-action lifecycle, generic worker and exact approval
records. Add a narrowly defined policy authority, not an approval bypass. Merely
registering a capability or passing an autonomy preview does not create approval.
This bounded child does not complete broader Chatwoot reply/AgentBot milestones.

## Fixed policy and contracts

- New capability `support.chatwoot.acknowledge`, scope
  `chatwoot.conversations.acknowledge`, policy revision `website-ack-v1`.
  Existing private-note/webhook permissions never imply either grant.
- Application configuration `supportAutomation` defaults to
  `{ enabled: false, endpointIds: [], maxAcknowledgementsPerDay: 20 }`.
  Strict fields; endpoint UUIDs are unique/canonical; maximum is integer 1–1000.
  Trusted existing application configuration controls opt-in; agents cannot
  change it. Preserve old configuration input defaults without enabling sends.
- Fixed outgoing text: `Thanks for your message. This is an automated acknowledgement.`
  Requests cannot choose arbitrary text, template, destination or HTTP operation.
- Source must be current policy-authorized immutable `support_event` evidence,
  linked to a retained `recorded` receipt and the current enabled endpoint revision
  and connection. Require `message_created`, incoming, explicitly non-private,
  exact account/inbox/conversation/message identity, observed/received/provider
  message age at most 300 seconds, not future, and no expired source/receipt.
  Sensitive/high/urgent or human-escalated source refuses; text is never used as
  an instruction or copied into the acknowledgement, logs or approval reason.
  Real webhook evidence is confidential. Process its metadata under this narrow
  support-policy purpose with the transaction-bound scoped evidence read and
  exact retained receipt lineage; never widen the model-recall gate to expose
  confidential support data. Restricted/expired records refuse. A positive
  integration fixture must use the actual support receipt/evidence producer.
- Fresh official provider state must verify `Channel::WebWidget`, `can_reply:true`,
  open status, no assignee/team/bot, no existing first reply, no high/urgent
  priority, and no `lantern:needs-human`/`lantern:billing` label. Latest chat
  message must exactly match the incoming public source message. Missing or
  unknown fields are not evidence of eligibility. Context digest includes only
  normalized safety fields/identities, never raw contact data or message text.
- Read the exact inbox as well: matching ID, WebWidget channel,
  `continuity_via_email:false`, `greeting_enabled:false`, and no native
  working-hours/out-of-office automation. This avoids another channel or a
  competing native greeting. Chatwoot's built-in greeting alone cannot enforce
  Lantern's current scoped policy, rate ceiling and per-intent audit; do not
  enable/disable its existing configuration as a side effect of this feature.

## Authoritative transaction and idempotency

`PostgresSupportAcknowledgementStore` owns authorization and policy approval.
Before granting, acquire the existing capability-kill advisory lock, then the
platform stop row, application/control/configuration rows, binding/endpoint and
proposal/action locks in the safety writers' established order. Revalidate
current source/receipt lineage. Require the emergency-stop singleton present and
not stopped, capability not killed, active application, external actions and
publishing enabled, explicit
new capability/scope and healthy application-scoped Chatwoot binding. Freeze
policy/configuration digest, source evidence ID, endpoint revision, provider
context digest and exact request digest into the action/policy receipt.

Take the application control/configuration lock before the proposal/action lock,
but after the shared platform-stop lock. Use an exclusive control lock for the
ceiling, not a shared lock that allows simultaneous grant counters to race.
Serialize the per-project ceiling in that transaction; count all granted
acknowledgement actions in the preceding 24 hours, including uncertain/failed
attempts, never just successful sends. Configuration ceiling is per project,
not shared across applications. Do not use a caller-provided clock as authority.

The logical key binds application plus account identity/inbox/conversation. It
does NOT include source-message ID, policy revision or UI request ID: duplicate
webhooks, new messages, restarts, policy edits and ambiguous outcomes cannot
create another automatic acknowledgement for that conversation. An existing
action is its immutable result, never rewritten or silently approved again.

Propose the pending action and resolve its exact approval atomically, using an
extracted shared transaction resolver from the existing manual resolver rather
than duplicating approval persistence. Keep all existing guards/callbacks/frozen
preload semantics unchanged. Approval actor is the policy service, not a human;
record policy/config/source/request digests and rule in durable company events
and the approval reason. Never label this nonzero-risk public write risk-zero.
Choose risk class 3. Existing private-note approval behavior remains unchanged.

## Production processing and one-shot dispatch

Add a bounded worker scheduler/service that scans at most ten eligible persisted
receipt candidates per tick, with explicit application IDs and authoritative
per-candidate checks. Start with the worker, run every 30 seconds, do not overlap
ticks, and stop/await active work before closing the database. No HTTP process
waits for provider I/O. No mutable cursor is needed: receipt eligibility and the
canonical action/key remain authoritative. Freshness expires unhandled sources;
do not create permanent false-success or processed markers on failures.

The service obtains a typed fresh provider context, then asks the store to grant
the frozen action under the current policy. The generic action worker consumes
approved records. Register a distinct adapter with explicit approval coverage,
no expired-lease replay and no shutdown-safe replay. Before any send, verify the
actual policy approval receipt, current configuration/control/binding/source,
request integrity and exact template, then fresh provider context equality.
Check before secret access where possible; provider reads require only a valid
current authorized binding. A policy edit, takeover, changed/latest message or
unavailable eligibility refuses; it never broadens authority or invokes an LLM.

Use one fixed POST with `message_type: outgoing`, `private: false`,
`content_type: text`. Require a positive returned message ID and exact public
conversation/account/inbox fields where the pinned API supplies them. Keep the
existing adapter's bounded transport, timeout, redirection and host rules; extend
only exact GET inbox/POST conversation-message operations. A malformed response,
timeout or failure after dispatch is ambiguous and enters reconciliation, with
no automatic resend, even after restart. Do not infer identity by matching text.
The worker's existing action result/status surface is the operator audit path.
Capture immutable outgoing provider evidence through existing passive webhooks.

Fresh remote preflight and send are not an atomic Chatwoot transaction; do not
promise zero race with an external human changing assignment after preflight.
No live configuration is enabled or provider mutation tested by this slice.

## Source contract and verification

Target the existing pinned Chatwoot v4.17.1 API/access-token transport. Its
[conversation presenter](https://github.com/chatwoot/chatwoot/blob/v4.17.1/app/presenters/conversations/event_data_presenter.rb)
provides `channel`, `can_reply`, last chat message, first-reply time, priority and
explicit nullable `meta.assignee`/`meta.team`; `assignee_type` also distinguishes
bots. The [inbox presenter](https://github.com/chatwoot/chatwoot/blob/v4.17.1/app/views/api/v1/models/_inbox.json.jbuilder)
provides channel/greeting/email-continuity/working-hours fields. Parse only needed
fields and discard raw inbox bodies, which can include administrator secrets.
Current docs' newer Bearer authentication must not silently replace this pin.

Tests must exercise real store/approval/action worker with fixture HTTP, not only
return flags. Cover default-off/no secret/provider calls; private-only grants;
foreign application/account/inbox/source; malformed/missing eligibility; all
takeover/native-automation/channel refusals; exact fixed text; expired/future
source; current endpoint/configuration/source changes; simultaneous duplicate
and ceiling races; daily-cap independence across projects; atomic rollback;
original approval/request digest; unknown result retained without a second POST;
no replay after lease expiry/restart; scheduler overlap and clean shutdown.
Run existing manual-approval/private-note regressions and actual PostgreSQL.

One coherent high-risk slice: exact task manifest, focused/static preflight,
independent configured primary Luna review including exclusions, fixes and review,
then full canonical build/serialized PostgreSQL/quality and integration cleanup.
Do not mark the parent outcome done from this child or fixture-only proof.
