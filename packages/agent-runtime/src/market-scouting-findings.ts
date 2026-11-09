import { z } from "zod";
import type { Evidence } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  DefaultOpportunityRankingWeights,
  EvidenceIdSchema,
  HypothesisIdSchema,
  ObservationIdSchema,
  OpportunityIdSchema,
  type Hypothesis,
  type MarketScoutingCycleReceipt,
  type MarketScoutingFindingProjectionCheckpoint,
  type Observation,
  type Opportunity,
} from "@lantern/contracts";
import {
  canonicalSha256,
  deterministicUuid,
  scoreOpportunity,
} from "@lantern/core";
import type {
  LifecycleStore,
  MarketScoutingPendingFindingsProjection,
  PostgresMarketScoutingStore,
  PostgresEvidenceStore,
  SocialListeningStore,
} from "@lantern/db";
import {
  PublicDiscussionEvidenceContentSchema,
  publicDiscussionEvidenceSource,
  publicForumProvider,
} from "@lantern/contracts";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import type { ApplicationExecutionState } from "./application-execution-state.js";

const MarketScoutingWorkflowCategorySchema = z.enum([
  "planning",
  "tracking",
  "troubleshooting",
  "substrate",
  "harvest",
  "other",
]);

/** Ephemeral normalized input; raw forum text is never persisted in lifecycle prose. */
const MarketScoutingNormalizedCandidateSchema = z
  .object({
    workflowCategory: MarketScoutingWorkflowCategorySchema,
    questionText: z.string().trim().min(1).max(8_000),
    contextText: z.string().trim().max(8_000).default(""),
    sourceDate: z.iso.datetime().nullable(),
  })
  .strict();
type MarketScoutingNormalizedCandidate = z.infer<
  typeof MarketScoutingNormalizedCandidateSchema
>;

export type MarketScoutingFindingPolicy = {
  verifiedProductClaims: readonly string[];
  allowedTopics: readonly string[];
  forbiddenTopics: readonly string[];
};

export type MarketScoutingEvidenceHydrator = Pick<
  PostgresEvidenceStore,
  "getManyForModel"
>;

export type MarketScoutingCandidateNormalizer = (
  evidence: Evidence,
) => MarketScoutingNormalizedCandidate | null;

function normalizePublicDiscussionCandidate(
  evidence: Evidence,
): MarketScoutingNormalizedCandidate | null {
  if (evidence.source !== publicDiscussionEvidenceSource) return null;
  const content = PublicDiscussionEvidenceContentSchema.safeParse(
    evidence.content,
  );
  if (!content.success || content.data.lifecycle !== "active") return null;
  const text = [content.data.title, content.data.excerpt]
    .filter((value): value is string => value !== null)
    .join(" ")
    .trim();
  if (!text) return null;
  const lower = text.toLocaleLowerCase("en-US");
  const workflowCategory = /\b(harvest|yield|fruiting|flush)\b/.test(lower)
    ? "harvest"
    : /\b(substrate|spawn|compost|steril|pasteur)\b/.test(lower)
      ? "substrate"
      : /\b(log|track|record|journal|history)\b/.test(lower)
        ? "tracking"
        : /\b(plan|schedule|calendar|when)\b/.test(lower)
          ? "planning"
          : /\b(problem|issue|fail|trouble|not work|can't|cannot|help)\b/.test(
                lower,
              )
            ? "troubleshooting"
            : "other";
  return MarketScoutingNormalizedCandidateSchema.parse({
    workflowCategory,
    questionText: text,
    contextText: content.data.excerpt ?? "",
    sourceDate: content.data.sourceTime,
  });
}

function createCurrentPublicDiscussionEvidenceVerifier(
  socialListening: Pick<SocialListeningStore, "getMentionEvidenceState">,
): (evidence: Evidence) => Promise<boolean> {
  return async (evidence) => {
    if (evidence.source !== publicDiscussionEvidenceSource) return false;
    const parsed = PublicDiscussionEvidenceContentSchema.safeParse(
      evidence.content,
    );
    if (
      !parsed.success ||
      parsed.data.lifecycle !== "active" ||
      !["public", "internal"].includes(evidence.sensitivity) ||
      parsed.data.capturedAt !== evidence.createdAt
    )
      return false;
    const current = await socialListening.getMentionEvidenceState(
      evidence.applicationId,
      publicForumProvider,
      parsed.data.externalKeySha256,
    );
    return (
      current !== null &&
      current.lifecycle === "active" &&
      current.evidenceId === evidence.id &&
      current.sourceUpdatedAt === parsed.data.capturedAt
    );
  };
}

export type MaterializedMarketScoutingFinding = {
  evidenceId: string;
  observation: Observation;
  opportunity: Opportunity;
  hypothesis: Hypothesis;
  rank: number;
  sourceDateUnknown: boolean;
};

export type MarketScoutingFindingsResult = {
  findings: readonly MaterializedMarketScoutingFinding[];
  rejectedEvidenceIds: readonly string[];
  productClaimsRevision: string;
};

export type MarketScoutingFindingLifecycle = Pick<
  LifecycleStore,
  "createObservation"
> & {
  ensureOpportunityCandidate(value: Opportunity): Promise<{
    opportunity: Opportunity;
    created: boolean;
  }>;
  createHypothesis(
    value: Hypothesis,
    options?: { idempotent?: boolean },
  ): Promise<Hypothesis>;
};

const RULE_ID = "market_scouting.cultivation_workflow_fit";
const RULE_VERSION = "1.0.0";
const EVIDENCE_SOURCE = publicDiscussionEvidenceSource;
const FINDING_CONFIDENCE = 0.35;
const COOLDOWN_DAYS = 7;
const stopWords = new Set([
  "about",
  "after",
  "again",
  "also",
  "from",
  "have",
  "into",
  "just",
  "more",
  "that",
  "their",
  "them",
  "there",
  "these",
  "they",
  "this",
  "through",
  "with",
  "would",
]);

function words(value: string): readonly string[] {
  return [
    ...new Set(
      (value.toLocaleLowerCase("en-US").match(/[\p{L}\p{N}]+/gu) ?? []).filter(
        (word) => word.length > 2 && !stopWords.has(word),
      ),
    ),
  ];
}

function phraseAppears(phrase: string, text: string): boolean {
  const normalizedPhrase = words(phrase);
  if (normalizedPhrase.length === 0) return false;
  const textWords = new Set(words(text));
  return normalizedPhrase.every((word) => textWords.has(word));
}

function explicitlyAsksAboutWorkflow(question: string): boolean {
  return (
    question.includes("?") ||
    /\b(how|what|why|which|where|when|problem|issue|struggl\w*|help|cannot|can't|need|question)\b/i.test(
      question,
    )
  );
}

function matchVerifiedClaim(
  candidate: MarketScoutingNormalizedCandidate,
  policy: MarketScoutingFindingPolicy,
): { claim: string; fit: number } | null {
  const text = `${candidate.questionText} ${candidate.contextText}`;
  if (!explicitlyAsksAboutWorkflow(candidate.questionText)) return null;
  if (policy.forbiddenTopics.some((topic) => phraseAppears(topic, text)))
    return null;
  if (
    policy.allowedTopics.length > 0 &&
    !policy.allowedTopics.some((topic) => phraseAppears(topic, text))
  )
    return null;
  const textWords = new Set(words(text));
  const matches = policy.verifiedProductClaims
    .map((claim) => {
      const claimWords = words(claim);
      if (claimWords.length === 0) return null;
      const matched = claimWords.filter((word) => textWords.has(word)).length;
      const required = Math.min(2, claimWords.length);
      return matched >= required
        ? { claim, fit: matched / claimWords.length }
        : null;
    })
    .filter((match): match is { claim: string; fit: number } => match !== null)
    .sort(
      (left, right) =>
        right.fit - left.fit || left.claim.localeCompare(right.claim),
    );
  return matches[0] ?? null;
}

function validateEvidence(
  applicationId: string,
  expectedCompanyId: string,
  requestedIds: ReadonlySet<string>,
  evidence: Evidence,
): boolean {
  return (
    requestedIds.has(evidence.id) &&
    evidence.applicationId === applicationId &&
    evidence.companyId === expectedCompanyId &&
    evidence.source === EVIDENCE_SOURCE &&
    ["public", "internal"].includes(evidence.sensitivity) &&
    canonicalSha256(evidence.content) === evidence.contentSha256 &&
    Number.isFinite(Date.parse(evidence.createdAt)) &&
    Number.isFinite(Date.parse(evidence.observedAt)) &&
    (!evidence.expiresAt || Number.isFinite(Date.parse(evidence.expiresAt)))
  );
}

function findingIdentity(input: {
  applicationId: string;
  evidenceId: string;
  evidenceRevision: string;
  capturedAt: string;
  productClaimsRevision: string;
  workflowCategory: string;
}): string {
  return canonicalSha256({
    ...input,
    ruleId: RULE_ID,
    ruleVersion: RULE_VERSION,
  });
}

function buildFinding(input: {
  applicationId: string;
  evidence: Evidence;
  candidate: MarketScoutingNormalizedCandidate;
  claim: string;
  claimFit: number;
  productClaimsRevision: string;
}): MaterializedMarketScoutingFinding {
  const { applicationId, evidence, candidate, claim, claimFit } = input;
  const capturedAt = new Date(evidence.createdAt).toISOString();
  const sourceDateUnknown = candidate.sourceDate === null;
  const observedAt = candidate.sourceDate ?? capturedAt;
  const evidenceId = EvidenceIdSchema.parse(evidence.id);
  const identity = findingIdentity({
    applicationId,
    evidenceId,
    evidenceRevision: evidence.contentSha256,
    capturedAt,
    productClaimsRevision: input.productClaimsRevision,
    workflowCategory: candidate.workflowCategory,
  });
  const observation: Observation = {
    id: ObservationIdSchema.parse(
      deterministicUuid(`market-scouting:observation:${identity}`),
    ),
    applicationId: ApplicationIdSchema.parse(applicationId),
    observedAt,
    sourceType: "web",
    statement: `One public cultivation discussion raised a ${candidate.workflowCategory} workflow question relevant to the verified product claim “${claim}”. The question is a source claim; its product fit is an inference.`,
    evidenceIds: [evidenceId],
    confidence: FINDING_CONFIDENCE,
  };
  const deduplicationKey = canonicalSha256({
    applicationId,
    evidenceId,
    productClaimsRevision: input.productClaimsRevision,
    claim: claim.toLocaleLowerCase("en-US"),
    workflowCategory: candidate.workflowCategory,
    ruleId: RULE_ID,
    ruleVersion: RULE_VERSION,
  });
  const cooldownUntil = new Date(
    Date.parse(capturedAt) + COOLDOWN_DAYS * 86_400_000,
  ).toISOString();
  const opportunity: Opportunity = {
    id: OpportunityIdSchema.parse(
      deterministicUuid(`market-scouting:opportunity:${identity}`),
    ),
    applicationId: ApplicationIdSchema.parse(applicationId),
    observedAt,
    observationIds: [observation.id],
    audience: "People working through cultivation tasks",
    topic: claim,
    whyNow: sourceDateUnknown
      ? `One public discussion was captured at ${capturedAt}. Its publication date is unknown, so this is not evidence of a trend or change in popularity.`
      : `One public discussion dated ${candidate.sourceDate ?? "unknown"} raised this workflow question. A single source does not establish a trend or causal product need.`,
    productConnection: `This workflow may relate to the verified product claim “${claim}”. That connection is an inference, not an established product outcome.`,
    suggestedHypothesis: `For people working through ${candidate.workflowCategory} cultivation tasks, a change aligned with “${claim}” may address this workflow question; evaluate it with a separately approved experiment.`,
    estimatedHalfLifeDays: 14,
    confidence: FINDING_CONFIDENCE,
    risk: "low",
    derivation: {
      method: "deterministic",
      ruleId: RULE_ID,
      ruleVersion: RULE_VERSION,
      deduplicationKey,
      cooldownUntil,
    },
  };
  const hypothesis: Hypothesis = {
    id: HypothesisIdSchema.parse(
      deterministicUuid(
        `market-scouting:hypothesis:${canonicalSha256({ identity, opportunityId: opportunity.id })}`,
      ),
    ),
    applicationId: ApplicationIdSchema.parse(applicationId),
    opportunityIds: [opportunity.id],
    statement: opportunity.suggestedHypothesis,
    falsificationCondition:
      "A separately approved, scoped user test shows no meaningful improvement over the current cultivation workflow.",
    audience: opportunity.audience,
    confidence: FINDING_CONFIDENCE,
    createdAt: capturedAt,
  };
  const ranking = scoreOpportunity(
    {
      observationConfidences: [observation.confidence],
      opportunityConfidence: opportunity.confidence,
      opportunityRisk: opportunity.risk,
      observedAt,
      evaluatedAt: capturedAt,
      estimatedHalfLifeDays: opportunity.estimatedHalfLifeDays,
      impact: 0.35,
      effort: 0.5,
      fit: claimFit,
    },
    DefaultOpportunityRankingWeights,
  );
  return {
    evidenceId,
    observation,
    opportunity,
    hypothesis,
    rank: ranking.score,
    sourceDateUnknown,
  };
}

export function createMarketScoutingFindingsMaterializer(input: {
  evidence: MarketScoutingEvidenceHydrator;
  logger: Pick<LanternLogger, "warn">;
  isCurrentEvidence(evidence: Evidence): Promise<boolean>;
  assertCanWrite(evidence: Evidence): Promise<void>;
  normalizeCandidate: MarketScoutingCandidateNormalizer;
  lifecycle: MarketScoutingFindingLifecycle;
}) {
  return {
    async materialize(request: {
      applicationId: string;
      expectedCompanyId: string;
      evidenceIds: readonly string[];
      policy: MarketScoutingFindingPolicy;
    }): Promise<MarketScoutingFindingsResult> {
      const applicationId = ApplicationIdSchema.parse(request.applicationId);
      const expectedCompanyId = z
        .string()
        .trim()
        .min(1, "Company scope is required")
        .parse(request.expectedCompanyId);
      const evidenceIds = [...new Set(request.evidenceIds)]
        .map((id) => EvidenceIdSchema.parse(id))
        .sort();
      if (evidenceIds.length > 100)
        throw new Error(
          "Market scouting finding batches are limited to 100 evidence records",
        );
      const policy = {
        verifiedProductClaims: [
          ...new Set(
            request.policy.verifiedProductClaims
              .map((claim) => claim.trim())
              .filter(Boolean),
          ),
        ].sort(),
        allowedTopics: [
          ...new Set(
            request.policy.allowedTopics
              .map((topic) => topic.trim())
              .filter(Boolean),
          ),
        ].sort(),
        forbiddenTopics: [
          ...new Set(
            request.policy.forbiddenTopics
              .map((topic) => topic.trim())
              .filter(Boolean),
          ),
        ].sort(),
      };
      const productClaimsRevision = canonicalSha256({
        verifiedProductClaims: policy.verifiedProductClaims,
        allowedTopics: policy.allowedTopics,
        forbiddenTopics: policy.forbiddenTopics,
      });
      if (policy.verifiedProductClaims.length === 0)
        return {
          findings: [],
          rejectedEvidenceIds: evidenceIds,
          productClaimsRevision,
        };
      const evidenceRecords = await input.evidence.getManyForModel(
        applicationId,
        evidenceIds,
      );
      const requestedIds = new Set(evidenceIds);
      const recordsById = new Map(
        evidenceRecords.map((record) => [record.id, record]),
      );
      const findings: MaterializedMarketScoutingFinding[] = [];
      const rejectedEvidenceIds: string[] = [];
      for (const evidenceId of evidenceIds) {
        const evidence = recordsById.get(evidenceId);
        if (!evidence) {
          rejectedEvidenceIds.push(evidenceId);
          continue;
        }
        if (evidence.companyId !== expectedCompanyId) {
          input.logger.warn(
            {
              eventType: "market_scouting.findings_company_scope_refused",
              applicationId,
              companyId: expectedCompanyId,
              reason: "evidence_company_mismatch",
            },
            "Market scouting refused hydrated evidence outside company scope",
          );
          rejectedEvidenceIds.push(evidenceId);
          continue;
        }
        if (
          !validateEvidence(
            applicationId,
            expectedCompanyId,
            requestedIds,
            evidence,
          )
        ) {
          rejectedEvidenceIds.push(evidenceId);
          continue;
        }
        if (!(await input.isCurrentEvidence(evidence))) {
          rejectedEvidenceIds.push(evidenceId);
          continue;
        }
        const candidate = input.normalizeCandidate(evidence);
        if (!candidate) {
          rejectedEvidenceIds.push(evidenceId);
          continue;
        }
        const parsedCandidate =
          MarketScoutingNormalizedCandidateSchema.safeParse(candidate);
        if (!parsedCandidate.success) {
          rejectedEvidenceIds.push(evidenceId);
          continue;
        }
        if (
          parsedCandidate.data.sourceDate !== null &&
          Date.parse(parsedCandidate.data.sourceDate) >
            Date.parse(evidence.createdAt)
        ) {
          rejectedEvidenceIds.push(evidenceId);
          continue;
        }
        const matchedClaim = matchVerifiedClaim(parsedCandidate.data, policy);
        if (!matchedClaim) {
          rejectedEvidenceIds.push(evidenceId);
          continue;
        }
        const proposal = buildFinding({
          applicationId,
          evidence,
          candidate: parsedCandidate.data,
          claim: matchedClaim.claim,
          claimFit: matchedClaim.fit,
          productClaimsRevision,
        });
        await input.assertCanWrite(evidence);
        const observation = await input.lifecycle.createObservation(
          proposal.observation,
          { idempotent: true },
        );
        await input.assertCanWrite(evidence);
        const opportunityResult =
          await input.lifecycle.ensureOpportunityCandidate({
            ...proposal.opportunity,
            observationIds: [observation.id],
          });
        await input.assertCanWrite(evidence);
        const hypothesis = await input.lifecycle.createHypothesis(
          {
            ...proposal.hypothesis,
            opportunityIds: [opportunityResult.opportunity.id],
          },
          { idempotent: true },
        );
        findings.push({
          ...proposal,
          observation,
          opportunity: opportunityResult.opportunity,
          hypothesis,
        });
      }
      return {
        findings: findings.toSorted(
          (left, right) =>
            right.rank - left.rank ||
            left.opportunity.id.localeCompare(right.opportunity.id),
        ),
        rejectedEvidenceIds,
        productClaimsRevision,
      };
    },
  };
}

export class MarketScoutingFindingsProjector {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly dependencies: {
      store: Pick<
        PostgresMarketScoutingStore,
        | "listPendingFindingsProjections"
        | "getPolicyRevision"
        | "getPolicy"
        | "markFindingsProjectionComplete"
      >;
      evidence: MarketScoutingEvidenceHydrator;
      lifecycle: MarketScoutingFindingLifecycle;
      socialListening: Pick<SocialListeningStore, "getMentionEvidenceState">;
      loadApplication(
        applicationId: string,
      ): Promise<ApplicationExecutionState | null>;
      isStopped(): Promise<boolean>;
      logger: LanternLogger;
      now?: () => Date;
    },
  ) {}

  start(pollIntervalMs = 60_000): void {
    if (this.timer) return;
    void this.runPending();
    this.timer = setInterval(() => void this.runPending(), pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async runPending(limit = 50): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const pending =
        await this.dependencies.store.listPendingFindingsProjections(
          undefined,
          limit,
          undefined,
          true,
        );
      for (const cycle of pending) {
        try {
          await this.projectCycle(cycle);
        } catch (error) {
          this.dependencies.logger.error(
            {
              eventType: "market_scouting.findings_projection_failed",
              applicationId: cycle.applicationId,
              companyId: cycle.companyId,
              cycleId: cycle.cycleId,
              err: normalizeError(error),
            },
            "Market scouting findings projection remains pending for retry",
          );
        }
      }
    } catch (error) {
      this.dependencies.logger.error(
        {
          eventType: "market_scouting.findings_projection_scan_failed",
          err: normalizeError(error),
        },
        "Market scouting pending findings scan failed",
      );
    } finally {
      this.running = false;
    }
  }

  async projectCycle(
    cycle: MarketScoutingPendingFindingsProjection,
  ): Promise<void> {
    const receipt = cycle.receipt satisfies MarketScoutingCycleReceipt;
    if (
      receipt.applicationId !== cycle.applicationId ||
      receipt.policyRevision < 1 ||
      receipt.status === "executing" ||
      receipt.status === "admitted"
    )
      throw new Error(
        "Persisted market scouting projection receipt is invalid",
      );
    const revision = await this.dependencies.store.getPolicyRevision(
      cycle.applicationId,
      receipt.policyRevision,
    );
    if (
      revision?.companyId !== cycle.companyId ||
      revision.policyDigest !== receipt.policyDigest
    )
      throw new Error(
        "Market scouting projection policy revision is unavailable",
      );
    const application = await this.dependencies.loadApplication(
      cycle.applicationId,
    );
    if (
      application?.id !== cycle.applicationId ||
      application.companyId !== cycle.companyId
    )
      throw new Error(
        "Market scouting projection application scope is unavailable",
      );
    const currentPolicy = await this.dependencies.store.getPolicy(
      cycle.applicationId,
    );
    const assertAuthorized = async (claimsRevision: string): Promise<void> => {
      const [currentApplication, policy, stopped] = await Promise.all([
        this.dependencies.loadApplication(cycle.applicationId),
        this.dependencies.store.getPolicy(cycle.applicationId),
        this.dependencies.isStopped(),
      ]);
      if (
        currentApplication?.companyId !== cycle.companyId ||
        currentApplication.status !== "active" ||
        !currentApplication.controls.externalActionsEnabled ||
        policy?.lifecycle !== "active" ||
        policy.revision !== currentPolicy?.revision ||
        policy.policyDigest !== receipt.policyDigest ||
        canonicalSha256(
          currentApplication.configuration.verifiedProductClaims ?? [],
        ) !== claimsRevision ||
        canonicalSha256(currentApplication.configuration.contentPolicy) !==
          contentPolicyRevision ||
        stopped
      )
        throw new Error(
          "Market scouting findings projection is not currently authorized",
        );
    };
    if (currentPolicy?.lifecycle !== "active")
      throw new Error(
        "Market scouting findings projection is deferred until its policy is active",
      );
    if (currentPolicy.policyDigest !== receipt.policyDigest) {
      const superseded: MarketScoutingFindingProjectionCheckpoint = {
        disposition: "superseded",
        authorizingPolicyRevision: null,
        supersededByPolicyRevision: currentPolicy.revision,
        supersededReason: "policy_changed",
        findingCount: 0,
        rejectedCount: 0,
        findings: [],
      };
      const marked =
        await this.dependencies.store.markFindingsProjectionComplete({
          applicationId: cycle.applicationId,
          cycleId: cycle.cycleId,
          now: (this.dependencies.now ?? (() => new Date()))().toISOString(),
          projection: superseded,
        });
      if (!marked)
        throw new Error(
          "Superseded market scouting projection could not be recorded",
        );
      return;
    }
    const claims = application.configuration.verifiedProductClaims ?? [];
    const claimsRevision = canonicalSha256(claims);
    const contentPolicyRevision = canonicalSha256(
      application.configuration.contentPolicy,
    );
    const findings: MaterializedMarketScoutingFinding[] = [];
    const sourceUrls = new Map<string, string>();
    let rejectedCount = 0;
    const sources = revision.config.sources.filter(
      (source) => source.provider === publicForumProvider,
    );
    for (const source of sources) {
      const sourceReceipt = receipt.sources.find(
        (entry) => entry.sourceId === source.sourceId,
      );
      if (sourceReceipt?.provider !== publicForumProvider) continue;
      const evidenceIds = [...new Set(sourceReceipt.evidenceIds)];
      if (evidenceIds.length === 0) continue;
      const verifyCurrentEvidence =
        createCurrentPublicDiscussionEvidenceVerifier(
          this.dependencies.socialListening,
        );
      const materialized = await createMarketScoutingFindingsMaterializer({
        evidence: this.dependencies.evidence,
        logger: this.dependencies.logger,
        lifecycle: this.dependencies.lifecycle,
        isCurrentEvidence: verifyCurrentEvidence,
        assertCanWrite: async (evidence) => {
          await assertAuthorized(claimsRevision);
          if (!(await verifyCurrentEvidence(evidence)))
            throw new Error(
              "Current public discussion source changed before lifecycle write",
            );
        },
        normalizeCandidate: (evidence) => {
          const parsed = PublicDiscussionEvidenceContentSchema.safeParse(
            evidence.content,
          );
          if (
            !parsed.success ||
            parsed.data.sourceId !== source.sourceId ||
            parsed.data.lifecycle !== "active" ||
            !source.queries.some(
              (query) =>
                parsed.data.query
                  .replace(/^(?:local match|Firepanda search):\s*/i, "")
                  .toLocaleLowerCase("en-US") ===
                query.toLocaleLowerCase("en-US"),
            )
          )
            return null;
          sourceUrls.set(evidence.id, parsed.data.sourceUrl);
          return normalizePublicDiscussionCandidate(evidence);
        },
      }).materialize({
        applicationId: cycle.applicationId,
        expectedCompanyId: cycle.companyId,
        evidenceIds,
        policy: {
          verifiedProductClaims: claims,
          allowedTopics: [
            ...source.queries,
            ...application.configuration.contentPolicy.allowedTopics,
          ],
          forbiddenTopics:
            application.configuration.contentPolicy.forbiddenTopics,
        },
      });
      findings.push(...materialized.findings);
      rejectedCount += materialized.rejectedEvidenceIds.length;
    }
    await assertAuthorized(claimsRevision);
    const projection: MarketScoutingFindingProjectionCheckpoint = {
      disposition: "projected",
      authorizingPolicyRevision: currentPolicy.revision,
      supersededByPolicyRevision: null,
      supersededReason: null,
      findingCount: findings.length,
      rejectedCount,
      findings: findings.map((finding) => {
        const sourceUrl = sourceUrls.get(finding.evidenceId);
        if (!sourceUrl)
          throw new Error("Current source URL was not hydrated for a finding");
        return {
          evidenceId: finding.evidenceId,
          observationId: finding.observation.id,
          opportunityId: finding.opportunity.id,
          hypothesisId: finding.hypothesis.id,
          rank: finding.rank,
          claim: finding.opportunity.topic,
          sourceUrl,
          sourceDate: finding.sourceDateUnknown
            ? null
            : finding.observation.observedAt,
          sourceDateUnknown: finding.sourceDateUnknown,
        };
      }),
    };
    const marked = await this.dependencies.store.markFindingsProjectionComplete(
      {
        applicationId: cycle.applicationId,
        cycleId: cycle.cycleId,
        now: (this.dependencies.now ?? (() => new Date()))().toISOString(),
        projection,
      },
    );
    if (!marked)
      throw new Error(
        "Market scouting findings projection checkpoint was not persisted",
      );
    this.dependencies.logger.info(
      {
        eventType: "market_scouting.findings_projected",
        applicationId: cycle.applicationId,
        companyId: cycle.companyId,
        cycleId: cycle.cycleId,
        findingCount: projection.findingCount,
        rejectedCount,
      },
      "Market scouting source cycle projected into canonical findings",
    );
  }
}
