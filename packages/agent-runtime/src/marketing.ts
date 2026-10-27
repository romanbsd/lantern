import { AssetQualityReviewTaskSchema } from "@lantern/contracts";
import {
  companyDefinitionSchema,
  parseCompanyDefinition,
  type AgentResult,
} from "@lantern/company-model";
import {
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresAssetReviewStore,
  PostgresLifecycleStore,
  PostgresEveRunBindingStore,
  type DatabaseClient,
} from "@lantern/db";
import { PostgresCompanyMemory, type CompanyMemory } from "@lantern/memory";
import { customerVoicePromptProjection } from "@lantern/core";
import {
  waitForAgentInput,
  type AgentWorkerRuntime,
} from "./worker-runtime.js";
import { modelClassForMarketingCapability } from "./model-routing.js";
import { AgentResultProcessor } from "./agent-result-processor.js";
import type { AgentRunCoordinator } from "./coordinator.js";
import { marketingRolePacks } from "./marketing-role-packs.js";
import { marketingSessionBudgetLimits } from "./marketing-session-limits.js";
import { RoleDelegationService } from "./role-delegation.js";
import { type EveAgentRegistration, type EveHost } from "./eve-host.js";
import { ContentReviewCritiqueProcessor } from "./content-review-critique.js";
import {
  citedIds,
  prepareMarketingProductContext,
  projectPromptContent,
} from "./marketing-prompt.js";
import { loadApplicationExecutionState } from "./application-execution-state.js";
import {
  constrainGrowthMissionResult,
  growthMissionEvidenceIds,
} from "./growth-mission-policy.js";

const readOnlyActionCapabilities = new Set(["analytics.read"]);

function marketingActionRiskPolicy(capability: string): number {
  return readOnlyActionCapabilities.has(capability) ? 0 : 2;
}

export type MarketingModelConfig = {
  defaultModel: ModelPriceConfig;
  largeModel: ModelPriceConfig;
  maxOutputTokens: number;
};

export type ModelPriceConfig = {
  model: string;
  inputMicrosPerMillionTokens: bigint;
  outputMicrosPerMillionTokens: bigint;
};

function safeCostRate(value: bigint, name: string, roleId: string): number {
  const rate = Number(value);
  if (!Number.isSafeInteger(rate) || rate < 0) {
    throw new Error(`Eve ${name} cost rate is unsafe for ${roleId}`);
  }
  return rate;
}

export function createMarketingEveRegistrations(
  config: MarketingModelConfig,
): readonly EveAgentRegistration[] {
  const outputSchema = companyDefinitionSchema(
    "AgentResult",
  ) as EveAgentRegistration["outputSchema"];
  const limits = marketingSessionBudgetLimits();
  const sessionCostMicros = Math.ceil(
    limits.maxTokenCostUsdPerSession * 1_000_000,
  );
  if (!Number.isSafeInteger(sessionCostMicros))
    throw new Error("Eve session cost estimate is unsafe");
  return marketingRolePacks.flatMap((rolePack) => {
    const modelConfig = config[`${rolePack.modelClass}Model`];
    // Reserve for a whole bounded session, not a single 8k-token prompt. Eve's
    // limits are soft; this is conservative admission, not an invoice guarantee.
    const estimatedCostMicros = Math.max(
      sessionCostMicros,
      Number(
        (modelConfig.inputMicrosPerMillionTokens *
          BigInt(limits.maxInputTokensPerSession) +
          modelConfig.outputMicrosPerMillionTokens *
            BigInt(
              Math.max(
                config.maxOutputTokens,
                limits.maxOutputTokensPerSession,
              ),
            ) +
          999_999n) /
          1_000_000n,
      ),
    );
    if (!Number.isSafeInteger(estimatedCostMicros)) {
      throw new Error(`Eve cost estimate is unsafe for ${rolePack.id}`);
    }
    return rolePack.capabilities.map((capability) => ({
      capability,
      agentId: rolePack.id,
      agentRevision: rolePack.revision,
      model: modelConfig.model,
      modelClass: rolePack.modelClass,
      estimatedCostMicros,
      inputMicrosPerMillionTokens: safeCostRate(
        modelConfig.inputMicrosPerMillionTokens,
        "input",
        rolePack.id,
      ),
      outputMicrosPerMillionTokens: safeCostRate(
        modelConfig.outputMicrosPerMillionTokens,
        "output",
        rolePack.id,
      ),
      toolGrants: rolePack.toolGrants,
      connectionGrants: rolePack.mcpMethodGrants,
      outputSchema,
    }));
  });
}

export function registerMarketingCapabilities(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  config: MarketingModelConfig,
  coordinator: AgentRunCoordinator,
  host: EveHost,
  memory: CompanyMemory = new PostgresCompanyMemory(database.sql),
): void {
  const evidenceStore = new PostgresEvidenceStore(database.sql);
  const lifecycle = new PostgresLifecycleStore(database.sql);
  const eveBindings = new PostgresEveRunBindingStore(database.sql);
  const resultProcessor = new AgentResultProcessor(
    new PostgresExternalActionStore(database.sql),
    evidenceStore,
    memory,
    new PostgresLifecycleStore(database.sql),
    () => new Date(),
    marketingActionRiskPolicy,
  );
  const delegation = new RoleDelegationService(coordinator, evidenceStore);
  const critiqueProcessor = new ContentReviewCritiqueProcessor(
    new PostgresAssetReviewStore(database.sql),
  );
  for (const rolePack of marketingRolePacks) {
    for (const capability of rolePack.capabilities) {
      runtime.register(
        capability,
        async ({ run, progress, isCancellationRequested }) => {
          const modelClass = modelClassForMarketingCapability(capability);
          const qualityTask =
            capability === "marketing.quality"
              ? AssetQualityReviewTaskSchema.parse(run.input)
              : null;
          const existingBinding = await eveBindings.get(
            run.applicationId,
            run.id,
          );
          let productContext:
            | ReturnType<typeof prepareMarketingProductContext>["context"]
            | undefined;
          let preparedProductContextSha256: string | undefined;
          if (!existingBinding) {
            const applicationState = await loadApplicationExecutionState(
              database,
              run.applicationId,
            );
            if (!applicationState) {
              throw new Error(
                "Marketing application configuration is unavailable",
              );
            }
            const preparedContext = prepareMarketingProductContext(
              applicationState,
              {
                applicationId: run.applicationId,
                companyId: run.companyId,
              },
            );
            productContext = preparedContext.context;
            preparedProductContextSha256 = preparedContext.sha256;
          }
          const [listedEvidence, citedObservations] = await Promise.all([
            (qualityTask
              ? evidenceStore.getManyForModel(
                  run.applicationId,
                  qualityTask.evidenceIds,
                )
              : evidenceStore.listForModel(run.applicationId, 50)
            ).then((rows) =>
              rows.filter(
                (evidence) =>
                  evidence.sensitivity === "public" ||
                  evidence.sensitivity === "internal",
              ),
            ),
            qualityTask
              ? Promise.resolve([])
              : lifecycle.observationsByIds(
                  run.applicationId,
                  citedIds(run.input),
                ),
          ]);
          const presentEvidenceIds = new Set(
            listedEvidence.map((evidence) => evidence.id),
          );
          const missingCitedEvidenceIds = [
            ...new Set(
              [
                ...growthMissionEvidenceIds(run),
                ...citedObservations.flatMap((observation) =>
                  observation.evidenceIds.filter(
                    (evidenceId) => !presentEvidenceIds.has(evidenceId),
                  ),
                ),
              ].filter((id) => !presentEvidenceIds.has(id)),
            ),
          ];
          const citedEvidence =
            missingCitedEvidenceIds.length === 0
              ? []
              : await evidenceStore.getManyForModel(
                  run.applicationId,
                  missingCitedEvidenceIds,
                );
          const recentEvidence = [...citedEvidence, ...listedEvidence].slice(
            0,
            10,
          );
          await progress({
            stage: "model_started",
            capability,
            model: config[`${modelClass}Model`].model,
            modelClass,
            recentEvidenceCount: recentEvidence.length,
          });
          const promptInput = JSON.stringify({
            task: run.input,
            ...(productContext === undefined ? {} : { productContext }),
            ...(preparedProductContextSha256 === undefined
              ? {}
              : { preparedProductContextSha256 }),
            citedObservations: citedObservations.map((observation) => ({
              id: observation.id,
              statement: observation.statement,
              evidenceIds: observation.evidenceIds,
              confidence: observation.confidence,
            })),
            recentEvidence: recentEvidence.map((evidence) => ({
              id: evidence.id,
              source: evidence.source,
              observedAt: evidence.observedAt,
              confidence: evidence.confidence,
              contentSha256: evidence.contentSha256,
              content: projectPromptContent(
                evidence.source.startsWith("customer_voice:")
                  ? customerVoicePromptProjection(evidence.content)
                  : evidence.content,
              ),
            })),
          });
          const execution = await host.invoke({
            run,
            message: promptInput,
            isCancellationRequested,
          });
          if (execution.status === "waiting") {
            return waitForAgentInput(execution);
          }
          if (execution.status === "cancelled") {
            throw new Error(`Eve cancelled run ${run.id}`);
          }
          const parsedResult = parseCompanyDefinition<AgentResult>(
            "AgentResult",
            execution.output,
          );
          const value = constrainGrowthMissionResult(run, parsedResult);
          if (value !== parsedResult) {
            await progress({
              stage: "mission_result_constrained",
              omittedActionCount: parsedResult.proposedActions.length,
              omittedDelegationCount: parsedResult.delegationCandidates.length,
            });
          }
          const responseId = `eve:${execution.sessionId}:${execution.turnId ?? "completed"}`;
          const actualCostMicros = String(execution.usage.costMicros);
          const model = config[`${modelClass}Model`].model;
          const critiqueReview =
            capability === "marketing.quality"
              ? await critiqueProcessor.process(run, value, {
                  responseId,
                  model,
                })
              : null;
          const materialized =
            capability === "marketing.quality"
              ? {
                  proposedActions: 0,
                  citedMemories: 0,
                  retainedMemories: 0,
                  linkedMemories: 0,
                  materializedObservations: 0,
                  materializedOpportunities: 0,
                  materializedHypotheses: 0,
                }
              : await resultProcessor.process(run, value, {
                  responseId,
                  model,
                });
          const childRuns =
            capability === "marketing.quality"
              ? []
              : await delegation.createChildren(
                  run,
                  value.delegationCandidates,
                );
          await progress({
            stage: "model_completed",
            responseId,
            actualCostMicros,
            ...materialized,
            contentReviewId: critiqueReview?.id ?? null,
            delegatedRunIds: childRuns.map((child) => child.id),
          });
          return value;
        },
      );
    }
  }
}
