# Lantern

**Run product marketing across your apps without hiring a full team.**

Lantern gives solo founders and small studios a self-hosted way to replace
the day-to-day work of a product marketing team. It reads customer reviews,
compares store listings, drafts campaigns and measures which changes bring
people back.

Say you’ve just shipped a feature customers kept asking for. Lantern can
find the reviews that explain why it matters, compare how competing apps
describe it and draft a launch campaign using your product’s approved claims.
**You choose what goes live.** After launch, Lantern keeps the campaign,
the customer feedback and the results together so you can decide what to
try next.

[![What can Lantern do on its own? Configured jobs collect reviews, compare results and draft campaigns. Operators approve traffic changes, publication and submissions. People reply to customers, activate ads and merge code.](docs/images/operator-control.svg)](#where-lantern-stands)

**Pre-1.0 · Self-hosted · [AGPL-3.0-only](LICENSE)**

[Try it locally](docs/getting-started.md) · [Browse the docs](docs/README.md) ·
[Contribute](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md)

## What does a decision look like?

Suppose more people come back after trying a new onboarding flow. Should
you increase its share of traffic? Lantern checks the result against the
experiment’s holdout and records why it accepted or refused the request.
A stale measurement or a `continue` verdict blocks scaling. To change traffic,
an operator reviews a separate GrowthBook proposal that specifies the exact split.

[![Experiment flow. A refused scale request leaves traffic alone. An accepted decision can support a separate preview, approval, write and readback in GrowthBook.](docs/images/experiment-flow.svg)](docs/images/experiment-flow.svg)

[See the experiment cycle](docs/images/lantern.jpg) or try the
[decision example](docs/getting-started.md#follow-one-decision) without a
database, API key or model call. The [operator guide](docs/growthbook-experiment-operations.md)
covers the provider side.

## Where Lantern stands

Lantern is in active development. You can run the operator dashboard, API,
worker and agent fleet on your own infrastructure. Interfaces can change.
The [production proof drill](docs/g2-production-proofing.md) describes the
live evidence still needed before relying on unattended operation.

| Area                  | Available today                                                                                                              | Where the workflow stops                                                                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portfolio             | Manage applications, product packs, monthly budgets, schedules, runs and audit history. Inspect fleet health and pause work. | Customer workspaces have separate access. Public signup defaults to closed. [SaaS operations](docs/saas-operations.md)                                                  |
| Measurement           | Collect GA4, Search Console, PostHog, store and customer feedback evidence. Check event coverage, funnels and retention.     | Coverage depends on the connected source and configured events. [Evidence collection](docs/authoritative-evidence-collection-plan.md)                                   |
| Experiments           | Record plans and revisions, evaluate holdouts, review decisions and promote findings into memory.                            | GrowthBook writes require a separate credential, approval and readback. [Decision ledger](docs/experiment-decision-ledger-plan.md)                                      |
| Content and lifecycle | Draft and review campaigns, export social posts, schedule delivery and measure outcomes.                                     | Mastodon publishing binds approval to the request. Ambiguous results need reconciliation. [Operator controls](docs/capability-autonomy-operations.md)                   |
| App stores            | Compare Apple and Google listings, track keywords and reviews, stage artifacts and manage Google Play open testing.          | Submissions require approval of the exact artifacts. Live store changes still need production proof. [Provider setup](docs/mcp-factory-providers.md)                    |
| Support               | Collect Chatwoot themes, investigate conversations and turn reviewed signals into product feedback.                          | Approved actions cover private notes, labels, assignment, status and handoff. Customer replies remain with staff.                                                       |
| Paid media            | Reconcile spend, version drafts and simulate worst-case costs.                                                               | Provider previews can validate a draft. Activation, spend reservation and provider writes remain out of scope. [Planning guide](docs/paid-media-planning-operations.md) |
| Engineering           | Collect GitHub CI evidence, create approved issues and produce reviewable patches in isolated Daytona jobs.                  | Coding jobs cannot push, open pull requests, merge or release. [Sandbox runbook](docs/coding-sandbox-operations.md)                                                     |

## Get started

From a Git checkout with **Node.js 24–26**, try the configuration check in a
fresh clone. It uses only Node and a POSIX shell.

```sh
git clone --recurse-submodules https://github.com/romanbsd/lantern.git
cd lantern
env -u OPENAI_API_KEY ./scripts/docker-local.sh init
./scripts/docker-local.sh doctor
```

Expect `init` to create a private `.env.compose` file. **`doctor` exits 2 on a
fresh configuration** and lists the missing key and unreviewed example prices.
That completes the offline check. The full Compose stack requires Docker with
Compose v2, a provider key and reviewed prices. Follow the
[first-run guide](docs/getting-started.md) to reach the dashboard, or use
[the contributor setup](CONTRIBUTING.md) for local builds and tests.

## How it works

[![Component map. The dashboard sends commands to the API. PostgreSQL queues work for a worker, which calls provider adapters or delegates to Eve agents and records the outcome.](docs/images/component-map.svg)](docs/images/component-map.svg)

Operators use the [dashboard](apps/cms) or HTTP API. The
[server](packages/server) validates scope and records work in PostgreSQL.
The [worker](packages/agent-runtime) claims durable jobs and calls
[provider adapters](packages/adapters). Agents can propose changes. Code
checks authority, budgets and approval before dispatch, then records the
outcome. If delivery is uncertain, inspect the recorded attempt before retrying.

PostgreSQL owns evidence, approvals, accounting and fleet state. Derived memory
can be rebuilt from it. Product facts, terminology and claims policies live in
[versioned product packs](products). See the [architecture](docs/architecture.md)
and [agent guide](AGENTS.md) for the code paths and invariants.

## Where help is needed

- **Live verification.** Reproduce a specific adapter against a test account,
  including failure and recovery. Document which operations you exercised.
  The [S3 smoke test](docs/artifact-s3-live-smoke.md) shows the expected scope.
- **Recovery and measurement.** Improve coverage for interrupted agent work,
  missing observations and stale evidence. Start with the
  [fleet notes](docs/eve-self-hosting-notes.md) or [learning lifecycle](docs/evidence-learning-lifecycle-plan.md).
- **Self-hosting.** Rehearse installation and recovery on a clean host and report
  the first failing step with redacted output. See [Ubuntu deployment](docs/VPS_DEPLOYMENT.md)
  and [emergency stop](docs/platform-emergency-stop-operations.md).

Billing, teams, self-service integration setup and automated retention remain
open. Additional publishing destinations, ad activation and pull-request
automation would each need their own permissions, budget and recovery design.

## License and community

See the [contribution guide](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md)
and [security policy](SECURITY.md). Lantern is licensed under the
[GNU Affero General Public License v3.0 only](LICENSE). See [third-party notices](THIRD_PARTY.md)
for dependencies and pinned submodules.
