# M16-S01a Chatwoot passive webhook evidence

Status: implemented and security-reconciled on the integration branch; real Chatwoot signing-secret verification remains unproven.

## Delivered boundary

An explicitly configured Chatwoot account/inbox endpoint can submit signed passive webhooks. The request path authenticates raw bytes, validates the exact binding, normalizes bounded metadata, and transactionally records a receipt, immutable evidence, and company event before acknowledging.

```mermaid
sequenceDiagram
  participant C as Chatwoot
  participant H as Webhook route
  participant P as PostgreSQL transaction
  C->>H: timestamp + HMAC + raw body
  H->>H: authenticate and bind endpoint
  H->>P: normalized metadata and signed-body replay key
  P->>P: lock and revalidate endpoint plus connection
  P->>P: receipt + evidence + event
  P-->>H: recorded or duplicate
  H-->>C: 202
```

## Reconciliation decisions

- The unsigned delivery header is metadata only; replay identity derives from authenticated body bytes plus endpoint revision.
- The receipt transaction revalidates and locks endpoint revision, connection state, capability, scope, binding, and secret reference.
- Oversized delivery IDs are rejected, never truncated into collision aliases.
- Canonical evidence contains hashed provider references and derived metadata only. Free-form customer text is withheld.
- Customer-linked receipts and evidence receive bounded retention, and ordinary evidence reads hide expired records.

## Remaining follow-up

M16-S01b owns correction/current-state projection, provider read APIs, expiry cleanup, and a real-service fixture. Passive intake grants no reply, note, label, assignment, or AgentBot authority.
