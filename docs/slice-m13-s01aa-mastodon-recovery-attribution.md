# M13-S01aa — operator recovery attribution judgments

Record a human attribution judgment for a unique Mastodon recovery candidate as
canonical evidence. **This is not publication acceptance:** the action remains
unchanged, the account guard is not cleared, and no publication or replay is
authorized. A replay confirms historical judgment, not current action state;
refresh triage for that state. Recorded candidates contain only status IDs and digests, not enough
information to fabricate a canonical publication.

## Operator workflow

1. Open external-action triage and inspect a current-attempt unique recovery
   observation, its dispatch intent, uncertain result and read completion time.
2. Enter an attribution reason and explicitly acknowledge that matching text,
   account and time provide a candidate, not independent proof of causality.
3. Choose **Record attribution judgment**. Confirm the returned evidence ID.
4. On an ambiguous response, retry the saved request. Do not reload or create a
   different request before inspecting application Evidence: a write may already
   have committed. The saved request is in component memory, not durable browser
   storage. There is no automatic retry.

The command is `social_publication.recovery.attribute`, on the existing
authenticated Payload operator relay. Its application-scoped input includes
`requestId`, `actionId`, `observationId`, `expectedObservationSha256`, `reason`
and literal `attributionAcknowledged: true`. Actor identity comes from the
trusted relay, never the input. The displayed immutable observation is the
preview; its digest binds the submitted decision to that exact record.

## Persistence and authority

`OperatorCommandService` delegates to `MastodonRecoveryAttributionService` and
`PostgresMastodonDispatchStore.recordAttribution`, using the existing SQL pool.
No additional database, queue or provider credentials are needed. Migration
`0079` protects this evidence source against update, independent deletion and
truncation, validates its scoped observation/human/no-authority shape, and permits
owning application cascades. Unrelated evidence mutation policy is unchanged.

The transaction serializes the application/request identity. A matching replay
returns the existing receipt **before** checking current action eligibility;
changing the actor or input conflicts. Fresh decisions lock the scoped action
and application and require an active application, reconciling Mastodon action,
current attempt/request digest, immutable unique observation with matching
company/action/digest, and its exact recorded uncertain dispatch/result pair.
Non-unique, foreign, stale or unacknowledged candidates are refused.

The immutable `Evidence` record uses source `mastodon:recovery_attribution`,
human creator, observation causation link, action trace/correlation and original
observation digest provenance. Its content is the typed receipt, including the
reason, actor, time and explicit false authority/materialization flags. Confidence
`1` means confidence that the judgment was recorded, **not** confidence in causal
attribution. This source is not official-publication evidence and must never
count as a publication or measured outcome.

Evidence and its existing company event/outbox are committed atomically through
`recordEvidenceInTransaction`. The operational/audit `recovery_attribution.confirmed`
event contains safe scope IDs, a stable application/evidence deduplication key,
the judgment timestamp and `confirmationOnly: true`, not the reason. It logs
each successful confirmation (including replays), not a new judgment count;
count canonical evidence/company events instead. An audit/response failure after commit is ambiguous; the
same request identity confirms the durable receipt on retry.

## Seams and limits

- The UI exposes judgments only for current reconciling unique candidates;
  server validation remains authoritative.
- Recording historical judgment does not release publishing kill switches,
  replace approval, change admission policy or require provider access.
- Older observations in the same current attempt may be attributed explicitly;
  this is a judgment about that observation, not a claim it is current provider
  state. A new attempt makes them ineligible for a fresh decision.
- Read observations, original uncertain checkpoints and account guard remain
  unchanged. Missing-result crash gaps remain a separate follow-on.
- Next slice: verified read of the selected status and deterministic atomic
  publication/evidence materialization, with explicit human confirmation and
  stale/current-state protection. Never provider POST or uncertain replay.

## Verification

Unit/interaction tests cover explicit acknowledgment, strict input, ambiguous
retry identity, refused/mismatched responses, evidence confirmation and audit
failures. PostgreSQL/HTTP tests exercise trusted relay authentication, immutable
evidence, digest/scope/attempt refusal, concurrent replay, actor/input conflicts
and unchanged action/guard/provider invocation count. These are controlled
provider fixtures, not live Mastodon or production proof.

Final validation on the reviewed snapshot:

- Full quality: 3,735 passed / 90 skipped, plus 23 offline VCR tests; lint,
  typechecks, dependency-use checks and shell syntax checks passed.
- Focused serialized PostgreSQL/API/UI: 139 passed. These exercise the real
  stores and authenticated HTTP relay with controlled provider ports.
- Production build: all Eve roles and Payload passed, including a rebuild after
  review fixes. The disposable fixture database applied migration `0079`.
- Configured OCR: initial range `05c56a6..e40f887` completed 9/9 source files,
  zero tool failures. Both actionable findings were fixed; fix commit
  `32d4a4d` completed 2/2 source files with zero findings or tool failures.
  Tests and documentation were inspected locally (OCR excludes them by default).
- Source-specific database immutability and rejected forged authority were
  tested; the owned disposable PostgreSQL container and volume were removed.

No live-provider, browser/VPS drill or production proof is claimed. Rough overall
project completion remains approximately **83%**; this closes the attribution
judgment seam, not publication materialization or missing-result crash recovery.
