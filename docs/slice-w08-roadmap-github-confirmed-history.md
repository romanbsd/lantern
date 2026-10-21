# W08 roadmap GitHub issue confirmation history

The roadmap item detail shows at most the 20 newest retained immutable GitHub
issue confirmation receipts for that exact application and item. Each row is
joined to its canonical external action and company scope, then checked against
the frozen action request, request digest, receipt, and confirmed effect before
the store returns a small display DTO. Repository links use the validated
owner/name frozen in that request and a fixed `https://github.com` origin.

This is historical evidence as of the recorded confirmation time. An empty
list means no matching confirmed receipt is currently retained; it does not
mean that no issue exists. The list is bounded and does not establish current
GitHub state or an engineering outcome. Reading history makes no provider call
and does not depend on current write controls, connection state, or credentials.

Focused evidence for this slice:

- The PostgreSQL receipt integration fixture exercises the production item
  history query after current controls and the write connection are disabled,
  verifies application/item isolation and confirms that history reads do not
  add receipt, evidence, or event rows.
- A query-shape unit test checks UUID rejection before SQL, parameterized scope,
  deterministic ordering, and the fixed `LIMIT 20`. It checks the bound, not a
  21-receipt production fixture.
- CMS page and component tests cover authentication/detail scope, setup absence,
  history failure propagation, minimal display props, and fixed-origin links.

These checks are focused implementation evidence. They do not certify the
combined batch, a live GitHub lookup, current remote issue existence, or a
production engineering outcome.
