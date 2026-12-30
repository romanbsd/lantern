# Lantern documentation

## Start here

| I want to…            | Start with                                                                                                                                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Evaluate Lantern      | [Capabilities and limits](../README.md#where-lantern-stands) and [first run](getting-started.md)                                                                                  |
| Understand a decision | [Decision ledger](experiment-decision-ledger-plan.md), [materialization](experiment-decision-materialization-plan.md) and [provider actions](growthbook-experiment-operations.md) |
| Change the code       | [Contributor setup](../CONTRIBUTING.md), [agent entry points](../AGENTS.md) and [development seams](development-seams.md)                                                         |
| Operate a deployment  | [Local runbook](operations-runbook.md), [emergency stop](platform-emergency-stop-operations.md) and [fleet recovery](eve-fleet-operations.md)                                     |
| Evaluate a release    | [Source release checks](releasing.md) and [live proof requirements](g2-production-proofing.md)                                                                                    |

Plans describe design intent and may include unfinished work. Check the
implementation and the relevant operator runbook for the action you intend to
take. Smoke tests can contact live services.

## Architecture

- [Lantern architecture](architecture.md)
- [Upstream assessment](upstream-assessment.md)

## Deployment and operations

- [Local operations runbook](operations-runbook.md)
- [Native Ubuntu deployment](VPS_DEPLOYMENT.md)
- [Native Git-push deployment](git-push-deployment.md)
- [SaaS operator runbook](saas-operations.md)
- [SaaS MVP scope](saas-mvp-plan.md)
- [Eve fleet operations](eve-fleet-operations.md)
- [Eve self-hosting notes](eve-self-hosting-notes.md)
- [Platform emergency stop](platform-emergency-stop-operations.md)
- [Coding sandbox operations](coding-sandbox-operations.md)
- [Capability autonomy review](capability-autonomy-operations.md)
- [Capability reliability](capability-reliability-operations.md)

## Providers and adapters

- [In-house provider MCPs](mcp-factory-providers.md)
- [OpenSoul organizational adapter](opensoul-organizational-adapter.md)
- [Mastodon mention collector](mastodon-mention-collector.md)
- [GrowthBook experiment operations](growthbook-experiment-operations.md)
- [Paid-media planning operations](paid-media-planning-operations.md)
- [XMPP agent tool protocol](xmpp-client-guide.md)

## Data and experimentation

- [Authoritative evidence collection](authoritative-evidence-collection-plan.md)
- [Continuous market scouting](continuous-market-scouting-plan.md)
- [Evidence-to-learning lifecycle](evidence-learning-lifecycle-plan.md)
- [Experiment decision ledger](experiment-decision-ledger-plan.md)
- [Experiment decision materialization](experiment-decision-materialization-plan.md)
- [Agent lifecycle materialization](agent-lifecycle-materialization-plan.md)
- [Agent result materialization](agent-result-materialization-plan.md)
- [ASO capability integration](aso-integration-plan.md)

## Development and testing

- [Development seams and failure recipes](development-seams.md)
- [Serialized slice validation](development-validation.md)
- [Development integration](development-integration.md)
- [HTTP test reliability](http-test-reliability.md)
- [Local OCR repair](ocr-local-repair.md)

## Live smoke tests

- [S3-compatible artifact smoke test](artifact-s3-live-smoke.md)
- [Customer-voice smoke test](customer-voice-live-smoke.md)
- [G2 production-proofing drill](g2-production-proofing.md)

## Project policy

- [Third-party provenance](../THIRD_PARTY.md)
- [Contributing](../CONTRIBUTING.md)
- [Security policy](../SECURITY.md)
- [License](../LICENSE)
