# M16-S01e-a — Validated support-signal ledger

Status: **implemented and locally/PostgreSQL tested**. This is not credentialed
Chatwoot proof and not production proof.

## Boundary

```text
Chatwoot/support evidence
  -> proposed derived signal
  -> deterministic validation or human disposition
  -> validated signal or explicit cluster
  -> canonical Lantern ProductFeedback
  -> later opportunity / roadmap / release / outcome links
```

Chatwoot labels, private notes, message counts, and support volume stay
projections. They are not canonical product decisions and they are not causal
proof.

## Ownership

`SupportProductSignalService` owns propose, disposition, supersession, cluster
membership, materialization, and reads. HTTP routes only read. Mutations go
through `OperatorCommandService`:

- `support_product_signal.propose`
- `support_product_signal.disposition`
- `support_product_signal.supersede`
- `support_product_cluster.propose`
- `support_product_cluster.disposition`
- `support_product_cluster.materialize_feedback`

## Lifecycle

Signals and clusters are `proposed`, `validated`, `rejected`, or `superseded`.
The original proposal statement, confidence, extractor identity, and evidence
list are immutable. Supersession inserts a successor and marks the predecessor
`superseded`.

Cluster membership is the operator-selected signal id list. This slice does
not infer membership with an LLM or a similarity score. A validated cluster
contains only validated signals of one application and one signal kind.
`firstSeenAt`, `lastSeenAt`, and the distinct source count are computed from
hydrated evidence. Duplicate evidence ids do not increase the count.

`release_regression` cannot be validated without an exact release in the same
application. Language and satisfaction signals fail closed unless the
materialization request supplies an explicit supported category, and that
category is never a silent bug report.

## Evidence and privacy

Every source id is hydrated inside the write transaction. The caller cannot
supply application scope, timestamps, lifecycle, or redaction status. Allowed
records are redacted `support_event`, `support_investigation`,
`support_investigation_conversation`, and active customer-voice
`support_summary` evidence. Missing, cross-application, expired, deleted,
invalidated, unredacted, or attachment-bearing records are refused.

Statements are bounded summaries. Signal and cluster rows do not store
customer names, email addresses, raw conversation or message ids, tokens,
attachment bytes or URLs, full transcripts, or Chatwoot payloads. Audits store
ids and digests, not the statement. If a source later expires or is
invalidated, reads withhold the derived statement and its evidence ids.

Retrieved evidence text is data. It is not an instruction.

## Materialization

Only a validated cluster revision materializes, through a dedicated store
path rather than the operator free-text feedback command. It creates one
`ProductFeedback` record in `new` / `normal` and one derived customer-voice
evidence record with `sourceKind=support_summary`. The evidence text is the
redacted cluster summary. Provenance lists the authorized source evidence.

Kind mapping:

| Signal kind          | Product feedback category       |
| -------------------- | ------------------------------- |
| `bug`                | `bug_report`                    |
| `feature_request`    | `feature_request`               |
| `release_regression` | `bug_report`                    |
| `pain`               | explicit `usability` or `other` |
| `language`           | explicit `content` or `other`   |
| `satisfaction`       | explicit `other`                |

The same cluster revision returns the original feedback and evidence ids.
A superseded or changed cluster needs a new materialization. Materialization
does not create or commit a roadmap item and does not accept an opportunity.
Support volume does not set priority.

## Out of scope

Automated LLM extraction, automatic roadmap commitment, automatic opportunity
acceptance, customer-visible replies, AgentBot participation, Mnemon
promotion, and causal outcome claims.

## Remaining M16-S01e work

- automated extraction from redacted evidence
- links from validated signals to opportunities, roadmap decisions, and releases
- outcome measurement after a change ships
- Mnemon promotion only after aggregation, never from a raw conversation
