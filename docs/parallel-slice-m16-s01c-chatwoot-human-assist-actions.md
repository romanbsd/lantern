# M16-S01c-a — Approval-gated Chatwoot human-assist actions

Status: **implemented and locally/PostgreSQL tested. Credentialed Chatwoot
proof and production proof are not claimed.**

This slice adds non-customer-visible Chatwoot operations. Customer-visible
replies and autonomous AgentBot participation stay in later slices.

## Operations

| Operation                    | Provider call                                                                         | Success rule                                        |
| ---------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `private_note`               | `POST /conversations/{id}/messages` with `private: true` forced by the adapter        | Validated private message response                  |
| `add_label` / `remove_label` | `POST /conversations/{id}/labels` with the full label list                            | Readback equals the requested set                   |
| `assign`                     | `POST /conversations/{id}/assignments` with exactly one of `assignee_id` or `team_id` | Conversation readback shows that target             |
| `set_status`                 | `POST /conversations/{id}/toggle_status`                                              | Response and conversation readback match the status |
| `handoff`                    | The same single assignment call, bound as its own operation                           | Same readback rule as assignment                    |

Chatwoot 4.17.1 ignores `team_id` when `assignee_id` is present, so a request
that names both is rejected. Handoff is not a hidden sequence of note, label,
and assignment. `snoozed` is sent without `snoozed_until`, which Chatwoot
treats as snooze-until-next-contact-reply.

Permitted labels, which remain projections and never canonical state:

- `lantern:bug`
- `lantern:feature-request`
- `lantern:known-issue`
- `lantern:needs-human`
- `lantern:billing`

## Approval and digest binding

`OperatorCommandService` dispatches `support.human_assist.propose` to
`SupportHumanAssistCommandService`. That service reuses
`findExternalActionReplay` and `proposeAndAuditExternalAction`. The stored
`ExternalAction` is `pending_approval` at risk class 2. Its `requestSha256`
covers the operation, application, connection, endpoint, account, inbox,
conversation, evidence IDs, idempotency key, caller input, and the provider
state observed before the proposal. Approving one digest does not approve a
changed payload. An identical idempotency key returns the original action; the
same key with different input conflicts.

Scope is `provider + external account + inbox endpoint → application`. Contact
identity, labels, conversation text, and application name are not used.

## Retry and reconciliation

The capability is registered without expired-lease retry safety. Errors that
occur before a mutating request, including transport failure and rate limits
on the preflight read, may be retried. A timeout or network failure after
dispatch is `outcomeUnknown` and moves the action to `reconciling`. Private
notes are not posted again after an ambiguous response. Desired-state
operations are successful only when a following provider read proves the
requested state. Chatwoot 4.17.1 exposes `content_attributes` as content-type
metadata, not a durable client correlation field, so the action id is not
written there. `external_action.resolve` remains the manual path for
approval and for closing a reconciling action.

## Configuration and privacy

The connection must be an enabled, healthy Chatwoot connection for the
application, with capability `support.chatwoot.human_assist` and granted scope
`chatwoot.conversations.human_assist`. The endpoint must be an enabled
`support_inbox` whose external account id matches the connection account
identity and whose inbox id matches the conversation. External actions must be
enabled on the application. Cited evidence must belong to that application.

Adapter logs record the operation, host, and status code. They do not record
the access token, private-note text, customer content, or raw identities.
Audit metadata records ids and digests only.

## What remains

- Credentialed execution against an authorized Chatwoot account
- Customer-visible replies
- Suggested replies
- AgentBot participation (M16-S01d)
- Support-to-product learning (M16-S01e)
