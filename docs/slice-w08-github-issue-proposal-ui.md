# W08 roadmap GitHub issue proposal UI

The roadmap item page can record an exact GitHub issue proposal through the existing `github_issue_create.propose` operator command. The form offers enabled repository bindings, allowed base branches, and matching application-scoped GitHub issue-write connections. It sends the operator's title and Markdown body unchanged.

This UI only records local intent. The canonical proposal service rechecks the current accepted roadmap decision, evidence, policy, grant, account, and binding. The resulting exact approval preview remains authoritative. Operators review proposals in the existing approvals inbox; this path never approves or publishes an issue.

The browser retains a command and idempotency key after an ambiguous response and retries that same command. It accepts a response only when the returned action and canonical request match the original application, roadmap item, repository, branch, write connection, title, and marker-appended body. This is a correlated receipt, not cryptographic verification or provider proof.

The roadmap page projects only binding identity/branch fields and connection ID/display name/account identity to the client. It does not pass setup records or secret references into the form.
