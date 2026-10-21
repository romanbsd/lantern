# M06: current product context for marketing runs

For an unbound new run, marketing capability handlers load the current
application's canonical `ApplicationConfiguration` and include an explicit
allowlisted projection in the prompt. The projection is labeled as
`current_application_configuration` and
`operator_configured_product_context_not_observed_evidence`. It supplies
planning context; it does not establish measured facts or grant authority.

The prompt carries application and company identity, product summary, configured
locale and locales, platforms, public host, package identifiers, stores,
lifecycle stage, goals, content policy, and content review policy. Analytics,
repositories, release artifacts, support automation, and controls are excluded.
The task remains a separate nested input, so task-authored `productContext`
cannot replace the canonical projection. A `preparedProductContextSha256` is
calculated over the exact projection and accompanies only the prepared new-run
message; it is not immutable history. For an already-bound run, the handler
skips current configuration loading and context preparation, then leaves
continuation, request digest, and recovery decisions to EveHost. EveHost remains
the lifecycle authority, including a binding race after the handler's lookup.
The full projected context is bounded to 8,000 UTF-8 bytes and oversized
configuration fails before host invocation; policy constraints are never
truncated. The existing model input reservation estimate is unchanged and is
not claimed to upper-bound the complete prompt.

Configuration is mutable current state, not an immutable historical product
pack. A correction is picked up by the next unbound run. Existing bound Eve
session continuations retain their original start message and are not rewritten by this
change. This is a prompt boundary for marketing planning, not provider proof,
verified factual claims, general FAQ behavior, public replies, or automatic
publication.

The pure projection tests verify its allowlist, scope, and digest. The PostgreSQL
boundary integration test invokes the registered production handler with real
application/configuration rows and a fake host that captures the message and
throws before result processing. It verifies fresh-run configuration reload,
task-context separation, and bound-run recovery with oversized or missing
current configuration; it does not exercise Eve or a real model provider.
