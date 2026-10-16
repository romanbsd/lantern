# W02l review brief

Review the actual-worker bootstrap and owned proof. Full requirements, evidence
and finding dispositions are in `slice-w02l-deployed-worker-bootstrap.md`; use
this compact file for `review-slice.sh --background-file` (8,000-character limit).

Production change: paired optional Eve HTTP Basic credentials, including private
`_FILE` variants, flow through normal worker config into the marketing Eve HTTP
client. Refuse incomplete/control-character/blank identities. Preserve exact
nonblank credentials. Plaintext credentials permit literal loopback only; DNS
names require HTTPS. No credentials in URL, generated config or logs. This is a
trusted fleet identity, not per-application connection authorization. Host auth
must be configured separately.

The owned Ubuntu proof spawns `packages/agent-runtime/dist/worker.js` directly.
It must use normal marketing.strategy registration, AgentResult validation,
result consumption, accounting, audit, projectors and graceful shutdown. Never
substitute a fixture handler, weaken tool grants or enable live/provider spend.
Only the model and granted checkpoint tool implementation are synthetic.

Authoritative queue: `AgentRunCoordinator.create` and pg-boss atomic admission.
The producer creates the disposable queue's short lease; production worker
defaults remain unchanged. Observe normal supervision/redelivery with a bounded
150-second fixture deadline, not manual unlocking or faster production polling.
Require original job/session, two distinct worker attempts, one effect, one
canonical result, one positive settlement with independent token arithmetic,
scoped completion audit and result-processor progress. Authentication and
incomplete-auth startup refusal, cancellation-before-dispatch, foreign get/cancel
refusal and unchanged original state are required. Missing evidence refuses.

Eve structured replies use `eve__reply`, not JSON text in assistant messages.
Independent effect assertions refuse missing/foreign checkpoints even if a model
reports success. Legacy text mode remains deliberately supported for older
restart proofs; deployed mode separately requires exact canonical AgentResult.

The owned host has one unpublished dynamically allocated health port, shared between environment
and probe. The launcher validates its explicit owned database environment before
spawn; coordinator and child use that same database. Foreign coordinator get's
contract is exactly `Run | null`, not arbitrary falsy values. Retain synthetic
foreign fixture rows and private artifacts until cleanup; never delete another
application's state.

Inspect tests/docs/Docker packaging locally: OCR defaults exclude them. Native
proof and complete build/PostgreSQL/quality are test evidence, not live-provider,
systemd or production certification. Incomplete OCR is never clean acceptance.

Closeout corrections: structured fixture replies apply only to the first logical
fixture task, not Eve's raw user-role message count (which includes client context).
Subsequent turns must retain normal continuity behavior. The summary comes
from the release barrier, while the harness expectation stays independent.
Private Docker exclusions must win even beneath explicitly included vendor
trees. Missing run evidence must fail with a diagnostic. Reuse one control-mode
predicate. OCR MCP launchers resolve `node` through PATH rather than a versioned
Homebrew Cellar path removed on upgrade; provider/model, budgets and tool
allowlists remain unchanged. The canonical graph indexes master, not this
worktree: verify against this committed source and fall back to source reads
when graph access is unavailable. Do not repeatedly chase absent graph tools.
