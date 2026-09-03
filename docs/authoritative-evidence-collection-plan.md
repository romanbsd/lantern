# Authoritative evidence collection slice

## Outcome

This slice turns evidence from a digest-only assertion into bounded, queryable,
application-scoped provider data. PageSpeed Insights is the first collector and
proves the connector contract without making Google analytics credentials part
of application configuration. The same worker and storage seams can later host
GA4, Search Console, app-store, social, CRM, support, and product telemetry
collectors.

## Decisions

- `Evidence.content` is canonical JSON. Lantern calculates and verifies its
  SHA-256 digest; callers cannot attest to unrelated content.
- A record is limited to 32 KiB of canonical JSON. Large raw provider responses
  belong in an artifact store, referenced by `artifactId`, with a normalized
  evidence record in PostgreSQL.
- Provider secrets remain worker environment variables. Application records
  contain identifiers and public targets, never credentials.
- Collection is a durable `Run` capability, not work performed by the HTTP
  process. pg-boss retries transient provider failures; invalid configuration
  and permanent provider responses do not retry.
- The evidence ID derives from the run, capability, and strategy. If persistence
  succeeded before run completion failed, a retry reuses the record and does
  not call the provider again.
- Marketing agents receive at most ten recent public/internal evidence records.
  Confidential and restricted records stay out of model context. Oversized
  content is omitted from the prompt, and the system instruction labels all
  evidence as untrusted data rather than instructions.

## Runtime flow

```mermaid
sequenceDiagram
  actor Operator
  participant API as Lantern HTTP API
  participant PG as Lantern PostgreSQL
  participant Queue as pg-boss
  participant Worker as Lantern worker
  participant PSI as PageSpeed Insights

  Operator->>API: create evidence.collect.pagespeed run
  API->>PG: transactionally persist run and initial message
  API->>Queue: enqueue in the same transaction
  Queue->>Worker: deliver application-scoped job
  Worker->>PG: check deterministic evidence ID
  alt evidence already exists
    PG-->>Worker: existing evidence
  else first attempt
    Worker->>PG: load active application and publicHost
    Worker->>PSI: fixed-destination performance request
    PSI-->>Worker: provider measurement
    Worker->>Worker: normalize, bound, and hash JSON
    Worker->>PG: persist evidence plus company event
  end
  Worker->>PG: complete run and persist result message
```

## Delivery phases

1. Add content to the shared company model and backfill legacy records with an
   explicit legacy-digest object.
2. Verify size and digest in `PostgresEvidenceStore`; expose list and exact get.
3. Add a mockable PageSpeed adapter with fixed provider destination, timeout,
   normalized output, safe logging, and explicit retry classification.
4. Register `evidence.collect.pagespeed` in the worker and accepted HTTP
   capability list.
5. Supply recent authoritative evidence to marketing runs as untrusted context.
6. Validate adapter normalization, retry behavior, worker idempotency,
   configuration failures, migrations, and PostgreSQL round trips.

## Acceptance criteria

- Evidence content and digest round-trip through PostgreSQL and a mismatch is
  rejected before SQL mutation.
- A successful PageSpeed run produces one evidence record tied to its company,
  application, trace, and causative run.
- Replaying the job after evidence persistence causes zero additional provider
  calls.
- PageSpeed 429/5xx and transport failures are retryable; invalid configuration,
  4xx responses, and malformed success responses are terminal.
- `LANTERN_PAGESPEED_API_KEY` is optional at process startup, worker-only, and
  never written to logs or provider evidence.

## Follow-on slices

- Add a schedule/trigger model so collection runs recur without manual enqueue.
- Add GA4 and Search Console collectors using OAuth service credentials or
  workload identity, with connection health represented separately from app
  configuration.
- Add artifact storage for raw large responses and retention policies per
  evidence sensitivity/source.
- Project evidence summaries and freshness into Payload, including a manual
  collect command and stale-source alerts.
- Let lifecycle agents select evidence by source, time window, and explicit IDs
  rather than only a recent bounded window.
