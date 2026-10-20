# Propose product signals from support labels

## Outcome and authority

An authenticated operator can turn one retained, metadata-only Chatwoot
conversation update into an **unvalidated proposal**, without retyping a signal
or exposing conversation text to a model. This is a bounded prerequisite of the
support-to-product outcome loop, not completion of release attribution or learning.

Use `support_product_signal.extract_label` through the existing scoped operator
command relay, with `applicationId` and `input:{sourceEvidenceId,signalKind}`.
Allowed kinds are `bug`, `feature_request`, and `pain`. No caller-supplied
statement, confidence, extractor, release, actor, label or timestamp is accepted.
The existing authenticated command actor remains human: the operator requests the
extraction; the recorded extractor is deterministic. There is no autonomous actor
claim, provider call, model invocation, scheduler, new table, automatic validation,
memory promotion or live enablement.

## Fixed extraction policy

Revision `support-label-v1` maps exactly these normalized provider labels:

| Kind            | Retained label                     | Statement                                                                                       |
| --------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| bug             | `chatwoot:product-bug`             | `Support case carries the product-bug label; a bug remains unverified.`                         |
| feature_request | `chatwoot:product-feature-request` | `Support case carries the product-feature-request label; a feature request remains unverified.` |
| pain            | `chatwoot:product-pain`            | `Support case carries the product-pain label; user pain remains unverified.`                    |

Extra labels are untrusted metadata and never copied into the proposal. A caller
chooses one allowed kind; its exact label must be present. Other mapped labels
do not authorize other kinds. Confidence is **0**, expressing no validated belief
from a label alone, not a calibrated probability. Extractor identity is
`support-label`, kind `deterministic`, revision `support-label-v1`. Locale,
app version and release are null. The source observation bounds the occurrence.

Only schema-valid `support_event` evidence with `eventKind:conversation_updated`,
`direction:unknown`, `isPrivate:false`, `contentState:not_applicable`, null text,
zero attachments, and a conversation reference qualifies. Message/bot text,
investigation evidence, customer-voice free text and raw labels never enter this
extractor. A retained label is a source claim, not a confirmed customer statement.

## Canonical transaction and replay

`SupportProductSignalService` validates the command and scope, delegates to the
existing store transaction, and audits a successful proposal without source
content. The transaction checks source eligibility and invokes the shared
canonical proposal validation/insertion helper. Existing manual proposals retain
their behavior.
Do not duplicate insertion, evidence links, events, digest or release validation.
Acquire a shared company lock before the application lock, matching the existing
acknowledgement path; an application-first/exclusive-company order can deadlock
with that path. Recheck the locked company identity after acquiring application
scope. A shared company lock is sufficient to prevent concurrent status changes.

Before extraction or replay require active application/company, a recorded
same-application receipt matching the evidence, unexpired retention/evidence,
no invalidation, a present provider-update timestamp, nonfuture observation and
provider-update timestamps, and age at most 30 days. Require a current enabled
endpoint at the receipt revision, enabled
healthy application-scoped Chatwoot connection, consistent account/inbox/company,
and its existing webhook capability/read grant. No external-action/publishing
grant is required because this writes only a local proposed signal.
Reject a receipt when a later recorded conversation update exists for the same
scoped connection/endpoint/conversation (compare provider update timestamps and
received ordering, including ties conservatively). Protect relevant rows during
the transaction; record a safe reason-coded refusal through existing HTTP errors.

Derive a stable UUID request identity from application, connection, endpoint,
conversation and signal kind. Do **not** include delivery/message/evidence id,
request attempt, time or policy revision. The application lock serializes races.
Exact replay returns the same signal; a newer evidence snapshot for an already
proposed case/kind conflicts rather than adding another case. Changed source
eligibility refuses even exact replay. Existing human validation, rejection,
supersession and clustering remain the only promotion paths. Do not automatically
supersede a rejected or superseded signal.

## Adverse cases and evidence

Contract/unit tests cover unknown kinds/fields, exact mapping, other-label
injection, null/future/stale timestamps, content/private/message/attachment
refusals and deterministic scoped identity. Negative fixtures must satisfy every
unrelated gate, with positive controls.

Real PostgreSQL tests use the actual support receipt producer/normalizer and
canonical service. Assert persisted proposed signal, fixed text/confidence,
extractor, evidence link, human actor and content-free audit. Exercise exact and
concurrent replay, two apps sharing provider ids, distinct conversations, changed
snapshot conflict, current-label/source refusal, expired/deleted/invalidated
evidence, private/message payloads, missing grants/disabled or stale bindings,
transaction rollback and no duplicate signal/events. Exercise the actual
authenticated operator-command endpoint, including unauthorized/foreign scope.
Do not infer success from a status code or mocked store call alone.

Run focused contracts/core/service tests and real PostgreSQL, independent frozen
committed-range review, then canonical build → serial PostgreSQL → quality because
this changes contracts and transactions. Preserve failed reports and review fixes.
No test or command here is authority for a live provider mutation or deployment.

## Subsequent work

An evidence-id input is deliberately bounded and operator-triggered. A later
worker can use the same application service with truthful structured actor
attribution, after its candidate selection, consent and scheduling policy are
specified. Release-linked predictions, observation windows, attribution
uncertainty and measured learning remain separate work. No autonomous-loop or
production-readiness claim follows from this slice.
