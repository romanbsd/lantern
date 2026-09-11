# M09-S01 audience, consent, and journey contracts

Status: implemented and reconciled on the integration branch; PostgreSQL verification remains a release gate.

## Delivered boundary

Lantern stores only application-scoped aggregate audience evidence. The delivery provider retains recipient membership, consent records, suppression identities, addresses, and device tokens. A journey binds a versioned segment criteria digest, explicit consent policy, suppression classes, locale policy, frequency cap, channel, and measurement window. The provider dry run must cite the exact selection-policy digest and opaque snapshot/source digests.

```mermaid
flowchart LR
  J[Versioned journey policy] --> D[Deterministic policy digest]
  P[Provider aggregate dry run] --> V[Lantern validator]
  D --> V
  C[Healthy scoped connection] --> V
  V --> E[(Immutable ready or blocked evidence)]
```

## Reconciliation decisions

- Only a `healthy`, enabled connection with `lifecycle.engagement.dry_run` is usable. `unchecked`, `checking`, `degraded`, `unreachable`, and `under_scoped` fail closed.
- Blocked evaluations are evidence too; equivalent retries return the original result.
- Evidence IDs include the operation namespace, preventing collisions with other application commands.
- Snapshot identifiers are SHA-256 references, not provider/customer identifiers.
- Provider provenance uses the upstream observation time and source digest.

## Remaining follow-up

Deletion reconciliation needs a production command/store caller before it can be classified implemented. M09-S02 must not send recipients until provider-side consent, suppression, and frequency-cap reconciliation is proven with a small approved cohort.
