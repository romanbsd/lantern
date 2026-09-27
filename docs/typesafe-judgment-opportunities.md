# TypeSafe judgment opportunities

The best TypeSafe opportunity is Lantern's content and evidence review path. Support-signal extraction and opportunity assessment are also strong candidates. Mnemon is excluded because it is planned for extraction from this repository.

> **Repository context:** Hindsight identified the validated support-signal ledger and product-feedback materialization initiative as a semantic decision seam. The recommendations below were verified against the current contracts and services.

## Ranked opportunities

| Priority | Opportunity                              | Current fragility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Suggested TypeSafe judgment                                                                                                                                                                                                                                                                                                                                       |
| -------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | Content claims and citation verification | Content review uses normalized substring matching and punctuation-based sentence splitting to detect sensitive or unsupported claims in [`packages/product-policies/src/content-review-policy.ts`](../packages/product-policies/src/content-review-policy.ts). A separate agent then returns a large generative critique object consumed by [`packages/agent-runtime/src/content-review-critique.ts`](../packages/agent-runtime/src/content-review-critique.ts).                                                              | Use a `Noul` for "does this passage make an externally verifiable claim?" and a `Choice` over `supports / contradicts / says_nothing` for each cited evidence passage. TypeSafe's official [citation-check pattern](https://docs.typesafe.ai/cookbooks/citation_check.md) maps almost exactly to this seam.                                                       |
| 2        | Support-signal extraction and clustering | The domain already defines six semantic kinds—bug, feature request, pain, language, satisfaction, and release regression—in [`packages/contracts/src/support-product-signals.ts`](../packages/contracts/src/support-product-signals.ts), but callers must supply the kind, statement, confidence, and cluster membership themselves. The service currently begins at "propose this structured signal" in [`packages/server/src/support-product-signal-service.ts`](../packages/server/src/support-product-signal-service.ts). | Run independent `Noul`s for each applicable signal kind over already-redacted evidence, then use a `Choice` for the dominant kind or `no_match`. Use another `Noul` for "do these two signals describe the same underlying problem?" to propose clusters. Only create `proposed` records; retain human validation or rejection and deterministic evidence checks. |
| 3        | Evidence-grounded opportunity assessment | Operators currently submit raw `impact`, `effort`, and `fit` numbers through [`packages/contracts/src/opportunity-planning.ts`](../packages/contracts/src/opportunity-planning.ts). Once supplied, the weighted calculation in [`packages/core/src/opportunity-ranking.ts`](../packages/core/src/opportunity-ranking.ts) is appropriately deterministic.                                                                                                                                                                      | Use three separate TypeSafe `Score` questions to estimate impact, effort, and product fit from the opportunity, cited observations, current product pack, and constraints. Persist distributions and confidence alongside the assessment. Keep Lantern's weighting, freshness, evidence-quality, and risk calculation unchanged.                                  |
| 4        | Social-listening escalation              | Crisis, privacy, and security escalation currently depends on short literal phrase lists in [`packages/core/src/social-listening.ts`](../packages/core/src/social-listening.ts). This misses paraphrases and can trigger on quoted or negated text. The source explicitly describes it as a temporary deterministic classifier.                                                                                                                                                                                               | Ask three independent `Noul`s: crisis risk, privacy exposure, and security incident. Combine them conservatively with existing keyword hits: either mechanism can flag a mention. Never let the model clear a deterministic safety hit or trigger an external action.                                                                                             |
| 5        | Market-claim extraction and verification | The market-claim handler expects the competitor, product, claim, URL, dates, and confidence to already be structured, then records them as an explicitly untrusted source claim in [`packages/agent-runtime/src/market-claim.ts`](../packages/agent-runtime/src/market-claim.ts).                                                                                                                                                                                                                                             | Use code to identify candidate spans and TypeSafe to select the relevant competitor, product, and claim spans. Then use `Choice(supports, contradicts, says_nothing)` against source context before proposing the existing typed input. Preserve the original source text and selected offsets so extraction remains auditable.                                   |
| 6        | Cross-project pattern abstraction        | Shared-pattern promotion currently rejects UUIDs, URLs, credential words, and configured product terms using regular expressions and substrings in [`packages/core/src/pattern-promotion.ts`](../packages/core/src/pattern-promotion.ts). That cannot detect indirect product facts or merely rephrased identifiers.                                                                                                                                                                                                          | Add `Noul`s for "contains application-specific facts or policy" and "is this a transferable abstract causal pattern?" Keep all deterministic leakage checks. This is lower priority because no production caller for `promoteSharedPattern` was found; wire a real lifecycle before investing here.                                                               |

TypeSafe's primitives fit these seams well: `Choice` selects among exclusive outcomes, `Noul` independently tests conditions that may coexist, and `Score` measures an ordered dimension. Its probability distributions can support risk-dependent routing, but thresholds should be calibrated using domain data rather than treating confidence as permission to act. See the TypeSafe documentation for [primitives](https://docs.typesafe.ai/primitives.md) and [confidence](https://docs.typesafe.ai/confidence.md).

## Recommended first pilot

Start with citation entailment in content review:

1. Keep deterministic checks for citation syntax, evidence existence, scope, lifecycle, lengths, locales, and prohibited literal phrases.
2. Hydrate each cited evidence record canonically.
3. Ask whether the evidence supports, contradicts, or does not address the claim.
4. Persist the complete judgment: question revision, model, state digest, probabilities, confidence, evidence IDs, and resulting routing decision.
5. Begin in shadow mode against human-reviewed assets. Compare Jev with the
   current checks and reviewer dispositions, including false passes, false
   rejections, latency, availability, and cost.
6. Canary the judgment on one low-risk application only after setting and
   testing thresholds from labeled examples. A confident answer is never an
   authorization to publish.

This is the safest pilot because it is read-only judgment over already-authorized evidence, has a measurable human-reviewed outcome, and does not require TypeSafe to originate facts or perform mutations.

## Keep a fallback for Jev failures

Jev is a new external service. Treat timeout, rate limit, authentication or
service error, malformed answer, missing question, invalid probability,
unsupported model, excessive latency, and a judgment that conflicts with
canonical evidence as an unavailable or suspect result. Record which condition
occurred and trip a bounded circuit breaker after repeated failures. Never
retry a billed call without an idempotent accounting decision, and never log
source text or credentials.

Use a fallback appropriate to each task:

| Judgment                            | Jev unavailable or suspect                                                                                                               | Safety boundary                                                                                                   |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Content claim and citation review   | Keep existing deterministic citation and policy checks; send ambiguous claims through the current bounded LLM critique and human review. | No automatic approval from a fallback verdict. Unsupported or contradictory claims remain blocked until reviewed. |
| Support-signal extraction           | Allow the existing manual structured proposal; a future bounded LLM extractor may be added after evaluation.                             | Preserve redaction, exact evidence links, and human cluster validation.                                           |
| Opportunity impact, effort, and fit | Ask the operator for the existing numeric inputs.                                                                                        | The ranking formula, budget, and risk rules stay deterministic.                                                   |
| Social-listening escalation         | Keep literal risk heuristics and route uncertain mentions to an operator.                                                                | Jev can add a risk flag but cannot clear a deterministic flag.                                                    |
| Market-claim verification           | Keep the submitted text as an untrusted source claim and require manual source review.                                                   | Do not promote it to verified evidence without source support.                                                    |
| Cross-project abstraction           | Do not promote the pattern.                                                                                                              | Existing leakage checks still run; absence of semantic review never broadens sharing.                             |

The optional LLM fallback uses the same scoped, redacted, canonically hydrated
input and a versioned output schema. Bound its time and budget, validate its
citations, persist the provider outcome and cost, and route invalid or uncertain
results to a human. If both providers fail, the existing heuristic or manual
path must remain usable for low-risk work; consequential actions fail closed.

Keep the provider choice behind one application service. Store the question
revision, provider/model, state digest, probabilities when available, fallback
reason, circuit state, and final human disposition. A feature flag can disable
Jev without a deployment, and a canary rollback must restore the previous
decision path. Use fault-injection tests for timeout, malformed response,
confidently wrong answer, outage, and recovery before Jev influences routing.

## Keep deterministic

TypeSafe should not replace:

- Zod or provider JSON parsing, cursor formats, UUIDs, timestamps, or schema validation.
- PII and credential redaction such as [`packages/core/src/customer-voice.ts`](../packages/core/src/customer-voice.ts). Semantic detection may supplement redaction, but must never certify that text is safe.
- Application scoping, evidence hydration, authorization, budgets, approvals, idempotency, audit, or mutation services.
- The opportunity-ranking formula after semantic dimensions have been produced.
- High-risk review requirements or operator dispositions.

No TypeSafe integration was found in the workspace at the time of this exploration.
