# Capture Apple listing screenshots through the App Asset Library

## Operator outcome and limits

An operator can opt into screenshot capture while refreshing the configured
Apple listing. Enumerate the selected version's localized screenshot placements,
materialize verified image bytes and an immutable source manifest through the
existing artifact/blob layer, then record the canonical listing snapshot. Keep
metadata-only refresh as the default and preserve its existing request behavior.

This is read-only collection, not upload, reordering, App Review submission,
custom-page/iMessage/video support, migration of an Apple account or a live-store
certificate. The broader screenshot/review milestone remains open.

## Current Apple contract, verified 2026-10-18

[API 4.5.1 release notes](https://developer.apple.com/documentation/appstoreconnectapi/app-store-connect-api-4-5-1-release-notes)
deprecate the old screenshot-set resources. Use the
[App Asset Library migration model](https://developer.apple.com/documentation/appstoreconnectapi/migrating-to-the-app-asset-library),
not an automatic fallback to deprecated endpoints.

Read the selected version localizations' [placements](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversionlocalizations-_id_-placements)
with `filter[placementType]=APP_SCREENSHOT`, `sort=placementGroupPosition` and
`include=image`. Apple documents that this sort determines display order; there
is no returned position attribute. Preserve relative response order within each
locale/group, including pagination. Use observed `placementGroup` identifiers,
not a hard-coded legacy device enum. No asset creation or catalog mutation.

The [image workflow](https://developer.apple.com/documentation/appstoreconnectapi/uploading-and-managing-image-assets)
and [ImageAsset contract](https://developer.apple.com/documentation/appstoreconnectapi/imageasset)
provide `imageAsset.templateUrl`, width and height after processing. Substitute
those dimensions and PNG format into the template. Capture rendered CDN bytes;
the new API has no original-upload checksum. Reject processing, failed,
rejected, archived or unknown image/placement states instead of presenting them
as complete. Preserve the processing/parent-state evidence in the manifest.

## Implementation seams

- Extend the existing strict Apple collection input with optional screenshot
  inclusion. Queue it through the same application-bound command service and
  operator submission identity. Default false/omitted makes no additional reads.
- Extend `AppleStoreListingCollector` with opt-in placement/image enumeration.
  Validate resource types, unique placement IDs, parent localization and image
  relationship identities, localization membership, complete pagination and
  dynamic group strings. Keep selected version/platform/app binding explicit.
  Bound screenshot reads to 100 and total placements to 500. Reject continuation
  cycles or origin/path escape rather than silently crossing resource scopes.
- Keep source normalization in the adapter. Use a small typed Apple source
  representation, not Apple JSON in the shared listing domain. Include source
  IDs, locale/group/order, image dimensions/template and source revision in the
  bounded receipt used for provenance. Metadata-only revisions retain the
  `apple-store-listings-v1:asc:<sha256>` form. Screenshot-enabled revisions use
  `apple-store-listings-v1:asc-screenshots:<sha256>` and fingerprint the entire
  raw provider receipt, including placement/image pages and their original
  ordering and attributes. An empty screenshot enumeration still carries the
  screenshot-mode marker. Publication preflight uses that exact marker to
  re-enumerate the same screenshot placements before writing metadata, without
  downloading image bytes; any changed raw receipt fails the immutable base
  check. The metadata-only request and hash behavior remain unchanged.
- Apple listing API requests keep redirects in manual mode so an authenticated
  request cannot silently move to another resource scope. A 3xx response is an
  explicit, non-retryable contract refusal with a static message and status
  code; its `Location` value is never exposed. This is an intentional security
  exception to otherwise unchanged metadata-only request behavior.
- Share low-level PNG/JPEG inspection where useful without making Google's
  expected digest optional. Apple's separate path validates header, dimensions
  and a locally computed SHA-256; its provenance says observed rendered bytes,
  **not** verified original upload. No new image library or dependency.
- Download only HTTPS Apple `mzstatic.com` hosts, with no credentials,
  authorization forwarding or redirects. Reject unsupported template tokens,
  unsafe URLs and invalid dimensions before download. Enforce timeout, streamed
  10-MiB image and 64-MiB unique-image batch bounds independent of declared sizes.
  Bound the immutable JSON source receipt to 2 MiB before persisting it.
- Wire the existing production registry to artifact capture before
  `recordCollectedSnapshot`. Bind artifact identity to application/account and
  observed content. Keep exact digest/size/format/dimensions and a bounded source
  manifest. Shared library images may appear in several placements; do not
  confuse valid reuse with duplicated placement IDs.
- Failure may leave immutable orphan artifacts for investigation, but must not
  create a complete listing snapshot. Record the scoped collection failure
  without logging JWTs, raw response bodies, signed URLs or image bytes.

Capture records the official responses and rendered bytes it observed. It does
not promise an atomic remote-store snapshot across several API reads or pixel
equivalence with the original upload. Current proposal use still rehydrates
artifact/evidence eligibility; existing metadata publication retains unchanged
screenshot references and does not gain screenshot-write authority.

## Adverse cases and acceptance

| Case                                                               | Required outcome                                                                                                                |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Metadata-only refresh                                              | Existing calls and normalized listing remain unchanged                                                                          |
| Screenshot baseline publication                                    | Re-enumerate placements without downloading bytes; allow a matching full receipt and refuse any raw receipt drift before writes |
| Ordered pages, dynamic groups, reused image                        | Exact scoped slots and stable digest-backed artifacts                                                                           |
| Foreign/missing parent or image, duplicate placement, bad locale   | Refuse before snapshot                                                                                                          |
| Processing/failed/unknown state, partial enumeration, cap/cycle    | Explicit failure, never a complete-empty fallback                                                                               |
| Unsafe URL/redirect, malformed template, oversized/truncated bytes | No unsafe fetch or snapshot                                                                                                     |
| Wrong format or dimensions                                         | No screenshot artifact accepted as verified                                                                                     |
| Blob persistence or later capture failure                          | No complete listing snapshot; immutable history retained                                                                        |
| Unknown UI request result                                          | Retain the original account, flag and operation identity                                                                        |

First add fixture-driven adapter and capture regressions. Exercise the actual
native adapter through worker, blob storage, PostgreSQL and listing read; test
authenticated queue/UI inputs and existing metadata-only/Google paths. Rebuild
exports, run affected checks, commit, complete configured OCR, then serialized
full build/PostgreSQL/quality acceptance and post-merge checks. Fixture results
are not live account or production proof.
