# M13-S01y — durable Mastodon reconciliation observations

Lantern now records the read-only recovery check performed after an ambiguous
Mastodon publication call. The observation is an immutable provider **source
claim**, linked to the exact uncertain dispatch, not permission to retry and not
independent proof of attribution.

## Production path

The existing publisher holds its company/account lock and uses its existing
PostgreSQL pool. After recording an uncertain provider result, it loads the exact
application/company/action/request/lease/attempt/dispatch tuple before reading
recent statuses. A fresh, bounded 15-second signal lets this read finish even if
the original write signal was aborted. No new POST, scheduler or control plane
is introduced.

Recovery considers at most 20 statuses. Candidates must have valid metadata, the
verified account ID, normalized approved text, and a provider timestamp in the
dispatch-bound window. That window starts 30 seconds before the committed
dispatch intent and ends at the earlier of 120 seconds after intent or 30
seconds after read completion. A full page is considered incomplete even if it
contains one match; duplicate matches are ambiguous.

| Observation           | Interpretation                                                            |
| --------------------- | ------------------------------------------------------------------------- |
| `unique_candidate`    | Exactly one candidate in a non-full, valid response; heuristic match only |
| `no_match`            | No qualifying candidate in the returned sample; not proof of absence      |
| `multiple_matches`    | More than one qualifying candidate; recovery refused                      |
| `incomplete_response` | Full page; unseen candidates may exist; recovery refused                  |
| `invalid_response`    | Metadata or text normalization unsafe; recovery refused                   |
| `read_failed`         | Provider read failed; candidate counts unknown, not zero                  |

The worker commits the observation **before** returning a recovered status to
the existing canonical publication/evidence path. Persistence or identity
failure produces `social_publication_reconciliation_unrecorded`: outcome
unknown, non-retryable, reconciliation required. Failed reads are durably
recorded and logged with safe failure categories, never raw provider bodies.

## Storage and operator interpretation

`mastodon_reconciliation_observations` stores immutable scoped records with
foreign keys to the action, dispatch intent and uncertain provider result.
PostgreSQL validates the linked root tuple, clock window, observation shape and
source-claim/no-permission markers. Identical storage replay returns the original
record; conflicting replay is refused. Late observations do not require a live
execution lease and never reactivate one.

The authenticated action-triage API and Payload's existing admission-history
page show the newest 25 observations from the current attempt. Filtering by
attempt happens before the limit. The snapshot declares omitted older records;
absence is unknown. These reads share the existing repeatable-read transaction
with action, admissions and provider checkpoints. No retry, acceptance or
publishing buttons are added.

Historical uncertainty is never overwritten. An observation alone does not
clear the account-wide unresolved-outcome guard. Existing canonical success
requires its response and provider reference; unresolved actions on the same
account still block reuse independently.

## Compromises and follow-on

- Identical text/account/time can come from an unrelated writer. A unique match
  remains heuristic, not an idempotency-key lookup, causal proof or measured
  business outcome. Normalized publication evidence retains its recovery flag.
- The window assumes provider/worker/database clocks stay within the documented
  tolerances. Clock skew can conservatively refuse recovery. A full page, delayed
  visibility or a failed read never proves the write did not happen.
- Records retain digests, counts, safe IDs and failure categories, not approved
  copy, tokens or raw status bodies. This table is operational history, not
  derived memory. It introduces no new provider or dependency.
- Only the existing **in-flight** ambiguous-call recovery is implemented here.
  A crash before result recording or before the read still leaves unresolved
  history. Post-crash operator-requested read-only reconciliation and explicit
  acceptance/materialization need a separate slice, with the same scope,
  approval, provenance and no-replay constraints.
- No live Mastodon write, VPS deployment or browser drill is claimed by these
  controlled-provider and PostgreSQL tests.

## Verification

Tests exercise matching bounds, malformed metadata/text, duplicate/full-page
refusal, fresh cancellation-independent read signals, safe read-failure logs,
identity drift and persistence-before-acceptance. Real PostgreSQL tests exercise
the worker/admission/dispatch/recovery/evidence path, unchanged uncertain
checkpoints, equal/conflicting storage replay, late recording, isolation,
immutable SQL guards and bounded current-attempt snapshots. Payload rendering
checks source-claim and unknown-count language without execution controls.

### Validated gates — 2026-10-08

- `./scripts/quality.sh` passed before and after OCR remediation: **3,705 passed,
  90 skipped**, plus **23 recorded-session tests**. Formatting, lint, all workspace
  type checks, unused-code checks and shell validation passed. Final coverage:
  statements **86.67%**, branches **80.54%**, functions **85.10%**, lines **87.87%**.
- Focused serialized suites: **165 passed**, including real PostgreSQL worker,
  recovery and migration paths plus operator rendering and the mounted,
  authenticated HTTP route with a non-empty recovery snapshot. The complete
  production migration chain was installed in a disposable database.
- Full production builds passed before and after remediation, including all Eve
  roles and the packaged Payload dashboard, using disposable database credentials.
- OCR's configured provider/model remained unchanged. The initial committed-range
  review completed **15/15 selected files**, with zero failed files or tool calls.
  Six cleanup findings were addressed: import grouping, readable conditional
  branches, one observation-field projection and shared validation/timeout
  constants. The committed-fix review completed **3/3 files**, zero findings and
  zero failed files/tool calls. Tests and documentation were also inspected locally.

These are implementation and controlled-provider/database test results, not
live Mastodon, browser end-to-end or production/VPS proof. No provider write was
replayed and no new execution controls were added.
