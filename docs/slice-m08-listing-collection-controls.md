# Queue Google Play listing reads from Payload

Native Apple metadata refresh uses the same form and submission path:
[replay-safe native Apple reads](slice-m08-apple-listing-collection-controls.md).

## Scope and authority

Task 99 makes the existing Play metadata/screenshot collector accessible from the
application listing workspace. The operator chooses one healthy, enabled,
application-scoped MCP connection matching the configured package. Only its ID,
display name and account identity reach the client; never its secret reference.
Metadata-only is the default. Screenshot capture is explicit and requires the
worker's existing object storage. Queuing is not collection success or permission
to publish. Apple screenshot capture, review snapshots and live parity remain separate.

The existing `google_play_listing_collection.queue` command gains a required
top-level logical `requestId`, excluded from worker input. `CollectionQueueService`
uses the existing actor-bound key and application/capability run ledger. It checks
authorization before replay. No new endpoint, ledger, grant or queue is added.
The shared collection-submission hook validates a matching run acknowledgement;
an HTTP success alone cannot clear an unresolved operation.

## Implementation seams

1. Extend the command contract/dispatcher and canonical queue method, reusing
   the GA4/GSC replay pattern and preserving its existing key namespace.
2. Extend `useCollectionSubmission` to Play. Retain normalized intent and UUID
   through network, non-2xx, malformed and mismatched acknowledgements; suppress
   concurrent submissions synchronously. Retention is in-session, not durable
   across page reloads; warn operators rather than claiming crash recovery.
3. Add a bounded listing collection form and wire the existing page's setup read
   to it. Disable edited settings while an operation is unresolved; expose
   uncertainty and queued run feedback, plus the application's Runs link.
   If refreshed options remove the selected binding, an unresolved operation
   keeps its original disabled option and exact retry; the server still checks
   current authorization. A stale pre-submit choice cannot dispatch. Starting
   another confirmed operation clears the binding and screenshot opt-in.
4. Test production command, queue/coordinator/PgBoss persistence, shared hook and
   actual DOM interactions. Inspect excluded tests/docs locally, then committed
   OCR and full serialized acceptance before master integration.

## Failure matrix

| Case                                          | Required behavior                                                     |
| --------------------------------------------- | --------------------------------------------------------------------- |
| Missing package or healthy matching binding   | Unavailable state, no command                                         |
| Portfolio/foreign/disabled/mismatched binding | Never offered; server independently refuses                           |
| No screenshot opt-in                          | Metadata-only input                                                   |
| Explicit opt-in                               | Exact flag reaches the existing collector                             |
| Double click before React renders             | One dispatch                                                          |
| Lost response/audit fault                     | Same normalized input and logical UUID recover one run/message/job    |
| Changed unresolved intent                     | No replacement dispatch                                               |
| Wrong app/capability/input or malformed ack   | Keep operation unresolved                                             |
| Same UUID with changed screenshot flag        | Canonical ledger refuses changed request                              |
| Binding revoked before replay                 | Authorization refuses replay                                          |
| Confirmed matching ack                        | Say queued, not collected; a deliberate new operation gets a new UUID |

No provider call, release, deployment, spend or production-readiness closure is
part of this slice. See [screenshot capture](slice-m08-google-play-screenshot-capture.md)
and [serialized acceptance](development-validation.md).
