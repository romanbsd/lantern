# Approved Apple writes through the in-house MCP

Task #305 continues read-transport adoption without replacing Lantern's existing
approval and publication state machine. It changes how exact Apple mutations
execute; it authorizes no live publication.

## Boundary

`registerAsoConnectPublicationActionAdapter` retains current application controls,
connection grants, immutable approved proposal/base hydration, and fresh native
Apple snapshot preflight. A scoped MCP writer is injected into the existing
`AsoConnectClient`. Validation and metadata reads continue through ASO Connect;
the two legacy logical update names route exclusively to the writer. Locale
creates use the same writer's exact-parent creator port.

The writer supports only:

| Logical step                 | Raw MCP operation                             |
| ---------------------------- | --------------------------------------------- |
| App-info localization update | `appInfoLocalizations_updateInstance`         |
| Version localization update  | `appStoreVersionLocalizations_updateInstance` |
| App-info locale create       | `appInfoLocalizations_createInstance`         |
| Version locale create        | `appStoreVersionLocalizations_createInstance` |

Scope is derived from the fresh provider receipt and approved target locales:
application ID, bundle/app ID, app-info/version parents, and existing localization
IDs with their locales. Frozen records prevent a caller from widening an existing
writer. Duplicate identities, unrelated IDs, wrong parents/bundle/locales and
unsupported operations fail before dispatch. Only allowlisted attributes are
serialized; the publication planner and update argument schemas reject extra
fields.

## Outcome and ambiguity

Every mutation validates bounded JSON:API identity and locale before returning
plain `{id, locale}` into the publication workflow. This logical port must not
return a protocol envelope. Existing readback verifies the complete target
listing and exact resource identity before success and evidence persistence.
Evidence provenance identifies ASO validation/readback and MCP execution.

After dispatch, failures are non-retryable reconciliation requirements, including
malformed output, mismatched identity and a lost response. A multi-step operation
may have partially applied; never replay it or fall back to another writer.
The external action remains the durable intent/outcome boundary; this slice adds
no separate per-step WAL. Structured per-mutation diagnostics contain scope IDs
and safe reason codes, not raw provider messages, bodies or credential material.

The in-house shared HTTP client disables redirects and implicit retries so a
single tool call cannot silently repeat or redirect a mutation. This generic
guard lives in `../mcp_factory`, not generated provider tools. All three provider
binaries build together; `--verify` runs core Rust tests in the same temporary
target before building. Intermediates are removed afterward.

## Verification

Focused tests cover exact payloads for all four operations; ID/bundle/parent/
locale refusal; null clears; duplicate and immutable scope; malformed or
oversized responses; private-error redaction; and lost-response refusal without
replay. Integrated publication tests use the existing planner and readback with
the real scoped writer while the ASO side is restricted to reads/validation.
The upstream redirect test asserts the unapproved target receives zero requests;
the failure test asserts one mutation request. Existing stale-base, locale
creation, partial-write and PostgreSQL publication drift suites remain required.

Committed-range independent review and canonical production build, serialized
PostgreSQL and quality checks precede integration. No Apple live-service or
publication proof is implied by these offline receipts.
