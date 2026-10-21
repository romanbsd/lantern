# Support cluster operator controls

The Support signals workspace lists the newest 200 application-scoped clusters and allows an operator to propose a cluster from currently validated, policy-authorized bug or feature-request signals. The detail page supports separate human validation or rejection and explicit feedback materialization. The canonical support-signal service remains responsible for checking scope, privacy, source eligibility, versions, replay, and audit for every command.

The initial materialization controls cover only bug and feature-request clusters, using the canonical defaults. Other kinds remain visible and read-only. Cluster counts describe source records; they do not claim priority, release attribution, or business impact. Text withheld by policy stays withheld.

Materialization receipts are current only when the cluster remains unblocked and validated, its canonical hash matches the receipt hash, and its current version is exactly one above the recorded pre-materialization version. Older receipts remain historical. A receipt records feedback and evidence identifiers; it does not establish a release effect or causal outcome.

All actions use the existing `support_product_cluster.propose`, `support_product_cluster.disposition`, and `support_product_cluster.materialize_feedback` operator commands. No automatic validation, prioritization, release attribution, provider action, or model call is added.

Reused request IDs with different input or cluster return HTTP 409 regardless of UUID letter case. Fresh IDs for an existing cluster revision converge to its receipt without applying mappings or duplicating feedback, evidence, materialization, or cluster events.
