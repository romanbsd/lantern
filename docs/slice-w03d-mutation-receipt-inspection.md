# W03d — Inspect confirmed provider writes

In the signed-in application workspace, open **Content actions** and enter a
canonical Payload publication action UUID. The view is read-only: inspecting an
action never contacts Payload, checks its current public URL, dispatches a write,
or grants approval/retry authority.

## Interpret the three states separately

| Display                             | Meaning                                                                   | Does not establish                                                    |
| ----------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Current action status               | Canonical action state read from Lantern                                  | Current public delivery                                               |
| Final publication record            | Lantern recorded the adapter's completed publication observation          | An independent or fresh public check                                  |
| Historical confirmed provider write | Immutable provider mutation receipt, retaining its first observation time | Approval now, final success, public delivery, or permission to replay |

The evidence link jumps to the normalized receipt details in this same scoped
view. It is not a new evidence browser or an external-provider link. Details
include evidence ID, first observation time, operation, provider document/revision,
provider status, approved request digest at confirmation, and recorded canonical
URL. Provider metadata is escaped as text; the URL is not clickable. No raw action
request, provider body, credential, or arbitrary stored error is projected.

No receipt is a distinct historical unknown, especially for legacy actions. It
does not prove that the provider was untouched. Corrupt, conflicting or unavailable
data fails the read instead of being disguised as an empty result.

## Shared read boundary

The existing authenticated external-actions router now serves
`GET /api/applications/:applicationId/external-actions/:actionId` for Payload
publication actions. Unknown/foreign/non-Payload actions return 404, malformed
identifiers or unsupported query parameters 400, and invalid/unavailable stored
projections 500. Responses use `Cache-Control: no-store`.

`PayloadActionReadService` is the shared projection for that HTTP route and the
Payload-authenticated operator page. Both validate the returned scoped DTO.
It uses the existing scoped action store and publication repository; the UI has
no SQL or mutation implementation. The repository checks receipt evidence against
the application's company, canonical action/company/request, and approved digest.
The service checks request hash, operation, URL and target status and separately
reads the final publication record. These are read-time observations, not a
transactional guarantee that the action cannot change immediately afterward.

The earlier task wording assumed a generic action-detail projection existed.
Source verification found only the generic list/resolve route and Mastodon-only
admission triage. This slice adds the minimal Payload read projection on the
existing route rather than broadening Mastodon contracts or adding a second
control plane. No table, provider executor, fleet behavior or policy changed.

## Adverse cases and acceptance

Tests cover authentication before lookup, foreign application/action/company and
digest refusal, malformed metadata, unsupported filters, legacy absence, safe
rendering and no provider/retry controls. The real PostgreSQL publication test
reads through the production service after a confirmed mutation plus HTTP 503,
then after a restart plus HTTP 404: the same first receipt survives, the final
record changes from absent to recorded, and only one provider PATCH occurs.
An approved-digest conflict must fail rather than return null.

Kanban task #24 tracks configured OCR and serialized production build,
PostgreSQL and quality acceptance. Local tests do not certify a browser session,
live publication or W03's independent public verification and compensation drill.
The fixed delivery wave remains **1/8 (12.5%)** and production gates **0/6**.
