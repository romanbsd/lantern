# Parallel implementation plan: M11-S02a official social publisher

## Outcome and ownership

Add one provider-neutral social publishing port and one canary official API adapter selected at dispatch time from current API viability. Own new social publisher adapter/service/store/route files; reuse M11-S01 packages read-only and do not edit lifecycle, support, or engineering-gate modules.

## Slice

- Bind an application to one exact provider account through least-privilege OAuth/OIDC credentials referenced outside PostgreSQL content and logs.
- Stage media and render an exact preview from an immutable export package revision.
- Require approval of account, revision digest, schedule, copy/media digest, and expected remote operation.
- Reuse one idempotency key through retries; on timeout, query remote state before retrying and preserve ambiguous outcomes.
- Enforce per-account rate and frequency policy deterministically and ingest publication status as evidence.

## Tests and done

Test wrong-account and cross-application access, stale package/approval, deleted credential, media mismatch, scheduled-time drift, duplicate submit, ambiguous timeout, provider rejection, rate limit, kill switch, and no credential/body leakage. The canary publishes only to a dedicated test account after approval. No listening, replies, DMs, or multi-network abstraction expansion belongs in this slice.
