# Bind Apple metadata writes to the approved native baseline

Task 101 fixes the Apple counterpart of the Play publication defect: an approved
subtitle change could also overwrite an independently changed editable description.
The independent fake-transport probe exercised the actual ASO client and observed
both fields being dispatched. No live service request was made.

## Design and scope

Reuse the canonical proposal/base integrity guard and scoped snapshot getter from
Task 100. The worker hydrates the immutable base and verifies its revision, target
digest and complete diff before loading credentials. Existing application controls,
healthy connection authority and approval-only action admission remain unchanged.

Apple is not a Google-style transactional edit. Its published and editable views
can differ. Native listing collection selects a specific app-info resource and
version, preferring eligible editable versions. Its existing source fingerprint
hashes the complete selected source receipt, including those resource identities.

Immediately before publication, use the existing API key and native read adapter
to collect IOS metadata again. Require its original, unnormalized receipt digest
to exactly match the approved native snapshot's source revision. Then bind ASO
Connect's app, app-info parent, selected version and existing localization IDs to
the identities from that receipt. Parse provider details only inside the adapter;
no provider DTO becomes a domain model, and no second state ledger is introduced.
One adapter helper constructs the complete source revision for both native
collection and publication; the worker stores it unchanged. Stored fingerprint
values retain the same format. Malformed credentials are controlled permanent
configuration failures, with the original cause retained.

Before any mutation, inspect every proposed locale. Writable text and per-view
locale membership must agree with the complete baseline or complete target; reject
unrelated drift, partial locale creation, wrong resource identities and unsupported
fields. Existing locales cannot silently acquire unapproved localization resources.
Whole-locale creation rejects Play-only short descriptions. Canonical keyword-array
diffs remain supported, but locale deletion and unrelated fields are not writable.
Keyword items containing commas refuse before dispatch: the upstream string wire
format cannot represent them unambiguously. Schema-normalized inputs are used
throughout these checks.

Keep the existing field-limited update/exact-parent creation mechanisms. Readback
must remain bound to the selected IDs and confirm all owned fields, not only those
written, plus the complete target locale membership. A failure after dispatch is
uncertain, retains its cause, and never authorizes an automatic replay.

## Intentional conservative limits

- Initial native preflight is IOS only. Other platforms need an explicitly bound
  collection path; do not guess a platform from an app ID.
- A stale native fingerprint, an ASO-publication-result snapshot, or an already
  changed provider receipt requires native recollection and renewed approval.
  Do not fall back to a weaker text-only check. If MCP observes the exact target
  after the verified native read, it may confirm a read-only no-op.
- The source fingerprint includes raw resource ordering and attributes. Harmless
  provider changes can therefore refuse publication. This is preferable to
  inventing an editable-version identity absent from the approved snapshot.
- Apple does not supply a cross-resource transaction here. Preflight/readback
  detect drift but cannot eliminate every concurrent-write window. Partial or
  unconfirmed writes remain manual-reconciliation cases.
- This is localized text safety, not screenshot publishing, release submission,
  live mutation certification, or a production gate closure.

## Adverse cases and acceptance

| Case                                                      | Required behavior                              |
| --------------------------------------------------------- | ---------------------------------------------- |
| Missing, foreign or corrupt base                          | Refuse before credential loading               |
| Native receipt or selected draft changes                  | Refuse before MCP mutations                    |
| Wrong app/bundle/app-info/version/localization            | Refuse before writes                           |
| Subtitle-only approval with description/name drift        | Zero updates or creates                        |
| Extra/duplicate/missing locale or partial locale creation | Refuse without repairing implicitly            |
| New approved locale                                       | Create under exact verified parents only       |
| Unsupported field hidden in locale creation               | Refuse before mutation                         |
| Later-locale preflight failure                            | No earlier locale was written                  |
| Postwrite identity/text/membership mismatch               | Uncertain, non-retryable reconciliation        |
| Valid approved subtitle update                            | Exact payload and immutable resulting evidence |

Tests use actual adapter methods and a real disposable PostgreSQL store/action
path, with fake native HTTP and MCP transports. The SQL fixture starts after
ExternalActionRuntime admission and does not constitute approval-lifecycle proof.
Acceptance additionally requires committed-range OCR, stable full build, serialized
PostgreSQL suites, quality/coverage and clean master integration.
