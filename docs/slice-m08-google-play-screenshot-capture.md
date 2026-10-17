# Capture verified Google Play screenshot evidence

Screenshot capture is opt-in and requires the worker's existing S3-compatible
artifact backend. This is a read-only collection feature, not screenshot upload
or approval to publish. It has fixture/PostgreSQL coverage; a credentialed Google
Play/CDN/object-store canary is separate work.

## Queue a collection

Open the application's listing workspace, choose a healthy matching Play MCP
connection and select **Include verified screenshot bytes**. Metadata-only is
the default. The form retains the same logical request through uncertain retries;
keep it open and inspect Runs rather than reloading or submitting a replacement.
A confirmed acknowledgement means queued, not completed. See the
[operator collection controls](slice-m08-listing-collection-controls.md).

Use the existing authenticated Payload command relay with this command shape,
using the application's actual UUID and bound connection UUID:

```json
{
  "type": "google_play_listing_collection.queue",
  "applicationId": "11111111-1111-4111-8111-111111111111",
  "requestId": "33333333-3333-4333-8333-333333333333",
  "input": {
    "connectionId": "22222222-2222-4222-8222-222222222222",
    "expectedAccountIdentity": "applications/org.gugl.spore",
    "includeScreenshots": true
  }
}
```

Those UUIDs illustrate the wire format, not existing records. The same input is
accepted by the existing scheduled capability `store_listing.collect.google_play`.
Omitting `includeScreenshots` preserves metadata-only behavior and needs no new
storage configuration. The worker refuses screenshot mode before any provider
read if object storage is not configured. Reuse the existing
[artifact storage configuration](artifact-s3-live-smoke.md); no second database,
credentials, worker or timer is introduced.

The command's top-level `requestId` is required and excluded from worker input.
Reuse it with the exact same command to recover an uncertain queue acknowledgement;
changing screenshot settings under that UUID refuses instead of creating a new run.

## Collection and evidence

Within one temporary Google Play edit, the adapter reads the listing and all
five documented screenshot classes for every returned locale: phone, seven-inch,
ten-inch, TV and wear. It retains provider array order as the zero-based position.
The edit is deleted before returning. Missing methods, malformed/duplicate image
IDs, unexpected pagination, more than 100 screenshot reads or more than 500
images refuse the collection rather than silently truncate it.

Google describes an image URL as a **preview**, not a guaranteed original-byte
download. Lantern accepts only direct HTTPS `googleusercontent.com` CDN responses
without credentials or redirects, with the exact declared hexadecimal provider
SHA-256. A transformed preview, unsupported hash, expired URL, invalid header,
content-type mismatch, inconsistent length or oversized stream cannot become a
valid screenshot reference. The adapter checks PNG/JPEG signatures and uses
`image-size` for header dimensions; it does not fully decode image pixels.
Downloads are bounded to 10 MiB each and 64 MiB of image bytes per capture.

The shared artifact layer validates bytes/digests and writes **all** screenshot
and receipt bytes to object storage, including small assets. PostgreSQL contains
scoped immutable metadata, not inline image bytes. Asset identity includes the
application, provider account, provider image ID and hash, so unchanged images
reuse exact references across runs. Reused objects are read and verified again.
The raw provider read receipt is retained separately for each run and linked via
`Evidence.artifactId`; it is internal evidence, never a log payload or memory fact.

Only after every image succeeds does the collector persist its evidence and
versioned listing snapshot. References carry artifact ID, exact digest, locale,
device class, position and parsed dimensions. A partial failure may leave useful
raw artifacts/receipt history but cannot advance the snapshot. Application
configuration, connection identity/grants and manifest revision remain enforced
by the existing queue/worker boundary.

A new collection request creates a fresh immutable observation even when the
provider state is unchanged. The state digest remains identical, so existing
proposals do not become stale solely because a later run observed the same state.
Request IDs still bind exact input; reusing one with changed data is refused.

## Inspect and troubleshoot

The listing dashboard shows recorded IDs, digests and dimensions without loading
remote preview URLs. An empty screenshot list is not asserted to prove provider
absence: historical metadata-only snapshots can have the same empty list.
Current-proposal consumers still use the
[reference-readiness check](slice-m08-listing-screenshot-readiness.md); historical
metadata is not a future object-availability certificate. Existing metadata
publication paths do not gain permission to mutate screenshots.

Operational logs use `google_play_listing.screenshots_materialized` and
`google_play_listing.collection_failed` with scoped IDs/counts, never bytes,
provider bodies or CDN URLs. For a failed capture, inspect its run and receipt
before correcting configuration or starting another explicitly requested read.

Evidence: adapter/download fixtures cover scope, ordering, read/image overflow,
redirects, streaming limits, timeouts, hashes and formats. Pure materialization
tests cover scope, stable reuse and aggregate byte limits. Real PostgreSQL tests
exercise adapter → worker → object backend → immutable metadata → snapshot, raw
receipt linkage, cross-app refusal and partial-failure non-advancement. The blob
backend in those tests is an in-memory fixture, not proof of a deployed S3 bucket.
The authenticated command and dashboard tests cover the production transport and
read-side representation. See [serialized validation](development-validation.md)
for the required complete gates.

Apple capture, owned-review/rating snapshot integration and live provider parity
remain [task 46](roadmap-specs-market.md#task-46--complete-screenshot-and-owned-review-snapshots).
The provider contracts are documented by Google's
[image resource](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.images),
[image listing method](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.images/list)
and [image types](https://developers.google.com/android-publisher/api-ref/rest/v3/AppImageType).
