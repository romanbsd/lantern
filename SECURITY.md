# Security policy

## Supported versions

Security fixes are applied to the current `master` branch and the latest tagged
release. Older revisions are not supported.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

Use GitHub's private vulnerability reporting on the repository:

1. Open the **Security** tab.
2. Choose **Report a vulnerability**.
3. Include a description, reproduction steps, affected revision, and impact.

If private reporting is unavailable, contact the maintainer
[@romanbsd](https://github.com/romanbsd) directly through GitHub.

Please include only the minimum data needed to reproduce the issue. Never send
real credentials, access tokens, customer data, or unredacted personal data.

## Scope

Lantern runs autonomous agents that can spend money, publish content, and call
external providers. High-value reports include:

- authentication, session, or authorization bypass;
- cross-application or cross-company data leakage;
- credential or secret disclosure;
- budget, approval, policy, or kill-switch bypass;
- prompt injection that crosses a trust boundary;
- server-side request forgery or unsafe outbound requests;
- sandbox escape or arbitrary code execution;
- unsafe artifact, archive, or file handling;
- audit-log or evidence tampering.

## Response

Reports are triaged on a best-effort basis. We will confirm receipt, assess
severity, and coordinate a fix and disclosure window with the reporter. Please
allow reasonable time for a fix before publishing details.

## Safe harbor

Good-faith security research that follows this policy, avoids privacy
violations, avoids service disruption, and does not access data beyond what is
needed to demonstrate the issue will not be pursued by the maintainers.
