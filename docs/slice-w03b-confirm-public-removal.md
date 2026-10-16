# W03b — Confirm public removal before recording success

The Payload publisher now accepts only HTTP 404 or 410 as confirmation that an
unpublished page is no longer public. Returned successful responses, access
denials, rate limits, server outages and non-confirming 3xx statuses raise
`unpublish_not_delivered`. Native fetch blocks redirects with `redirect: "error"`;
those rejected requests, like transport failures, raise `delivery_check_failed`.
Neither path records a successful publication event or its evidence.

This reuses the existing adapter and readback policy: if the mutation was applied
but public delivery was unconfirmed, the same action's retry checks the remote
document's identity and idempotency marker. An already-applied mutation is not
sent again. A later confirmed removal records one event and one immutable
observation; subsequent replay returns the existing result. Policy, exact approval,
request digest and application isolation remain unchanged.

## Regression evidence

- Status and transport matrix: 200/204, redirects, 304, 401/403, 429, 500/503 and
  unavailable transport all refuse; later 410 succeeds with exactly one PATCH.
- Native loopback HTTP fetch blocks a redirect and does not send the Payload
  credential to the public page. Later 404 readback still uses one PATCH.
- The real PostgreSQL repository receives no event or evidence on a 503;
  subsequent 404 produces one scoped compensation record and immutable evidence,
  with foreign-application lookup refused and replay deduplicated.

Build changed exports before focused tests. Use the guarded disposable database
workflow in [development validation](development-validation.md), then complete
configured OCR and stable build/PostgreSQL/quality gates. Reports and task state
are tracked on canonical local Kanban task #22.

Existing immutable evidence is not rewritten. The [W03a proof checks](slice-w03a-public-delivery-proof.md)
still refuse old observations that do not establish removal. This is locally
tested adapter behavior, not independent live public-page verification or a W03
closure. Delivery targets remain 1/8 (12.5%); production gates remain 0/6.
