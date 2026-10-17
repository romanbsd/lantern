import { AppTweakError, AppTweakKeywordMetricsClient } from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  AsoKeywordMetricsEvidenceContentSchema,
  AppTweakKeywordMetricsCollectionInputSchema,
  AppTweakKeywordMetricsResultSchema,
  ObservationSchema,
  appTweakKeywordMetricsAdapterRevision,
  appTweakKeywordMetricsCapability,
  appTweakKeywordMetricsReadScope,
  appTweakProvider,
  estimateAppTweakKeywordMetricsCredits,
  type AppTweakKeywordMetricsResult,
  type Observation,
} from "@lantern/contracts";
import {
  PostgresEvidenceStore,
  AppTweakCreditError,
  PostgresAppTweakCreditStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleStore,
  canonicalSha256,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type LifecycleSnapshot,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { ZodError } from "zod";

import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

const SOURCE_URL =
  "https://public-api.apptweak.com/api/public/store/keywords/metrics/current.json";
const CONFIDENCE = 0.7;
const ACTOR = { kind: "service", id: "apptweak-keyword-metrics" } as const;

type CollectionInput = ReturnType<
  typeof AppTweakKeywordMetricsCollectionInputSchema.parse
>;

export type AppTweakKeywordMetricsEvidenceStore = {
  record(evidence: Evidence): Promise<Evidence>;
};

export type AppTweakKeywordMetricsLifecycleStore = {
  snapshot(applicationId: string): Promise<LifecycleSnapshot>;
  createObservation(observation: Observation): Promise<Observation>;
};

export function createAppTweakKeywordMetricsHandler(dependencies: {
  credits: Pick<
    PostgresAppTweakCreditStore,
    "admit" | "recordOutcome" | "settle"
  >;
  timeoutMs: number;
  connections: Pick<IntegrationConnectionStore, "get">;
  evidence: AppTweakKeywordMetricsEvidenceStore;
  lifecycle: AppTweakKeywordMetricsLifecycleStore;
  collect(
    connection: IntegrationConnection,
    input: CollectionInput,
  ): Promise<AppTweakKeywordMetricsResult>;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  const logger = dependencies.logger?.child({ actor: ACTOR });
  return async ({ run, progress }) => {
    const input = AppTweakKeywordMetricsCollectionInputSchema.parse(run.input);
    const connection = await dependencies.connections.get(
      run.applicationId,
      input.connectionId,
    );
    if (!connection) {
      throw new NonRetryableAgentError("Integration connection not found");
    }
    const maximumEstimatedCredits =
      estimateAppTweakKeywordMetricsCredits(input);
    await progress({
      stage: "apptweak_keyword_metrics_started",
      connectionId: connection.id,
      keywordCount: input.keywords.length,
      maximumEstimatedCredits,
    });

    let admission: Awaited<ReturnType<PostgresAppTweakCreditStore["admit"]>>;
    try {
      admission = await dependencies.credits.admit(
        run.applicationId,
        run.id,
        canonicalSha256(input),
        connection.secretRef,
        dependencies.timeoutMs,
      );
    } catch (error) {
      if (!(error instanceof AppTweakCreditError)) throw error;
      logger?.warn(
        {
          eventType: "apptweak.credit_admission_refused",
          applicationId: run.applicationId,
          runId: run.id,
          connectionId: connection.id,
          errorCode: error.code,
          err: normalizeError(error),
        },
        "AppTweak credit admission refused",
      );
      throw new NonRetryableAgentError(error.code, { cause: error });
    }
    if (admission.call.companyId !== run.companyId)
      throw new NonRetryableAgentError("AppTweak run company mismatch");
    let outcome = admission.call.outcome;
    let providerError: unknown;
    if (!admission.replayed) {
      assertAuthorizedConnection(run, connection, input);
      logger?.info(
        {
          eventType: "apptweak.credits_reserved",
          applicationId: run.applicationId,
          runId: run.id,
          connectionId: connection.id,
          reservedCredits: admission.call.reservedCredits,
        },
        "AppTweak credits reserved before provider dispatch",
      );
      try {
        const result = AppTweakKeywordMetricsResultSchema.parse(
          await dependencies.collect(connection, input),
        );
        outcome = {
          success: true,
          creditsCharged: result.creditsCharged,
          result,
          errorCode: null,
        };
      } catch (error) {
        providerError = error;
        let errorCode = "apptweak.unavailable";
        if (error instanceof ZodError) errorCode = "apptweak.invalid_response";
        if (error instanceof AppTweakError)
          errorCode = `apptweak.${error.kind}`;
        outcome = {
          success: false,
          creditsCharged:
            error instanceof AppTweakError ? error.creditsCharged : null,
          result: null,
          errorCode,
        };
        // Only provider execution belongs in this catch. Persistence faults must
        // leave the intent unresolved, never masquerade as zero-credit failures.
        logger?.warn(
          {
            eventType: "apptweak.keyword_metrics_failed",
            applicationId: run.applicationId,
            runId: run.id,
            connectionId: connection.id,
            errorCode: outcome.errorCode,
            creditsCharged: outcome.creditsCharged,
            err: normalizeError(error),
          },
          "AppTweak keyword metrics collection failed",
        );
      }
      await dependencies.credits.recordOutcome(
        run.applicationId,
        run.id,
        outcome,
      );
    }
    if (!outcome)
      throw new NonRetryableAgentError("AppTweak call has no retained outcome");
    await dependencies.credits.settle(run.applicationId, run.id);
    logger?.info(
      {
        eventType: "apptweak.credit_outcome_retained",
        applicationId: run.applicationId,
        runId: run.id,
        creditsCharged: outcome.creditsCharged,
        success: outcome.success,
        replayed: admission.replayed,
      },
      "AppTweak credit outcome retained",
    );
    if (
      outcome.creditsCharged === null ||
      BigInt(outcome.creditsCharged) > BigInt(admission.call.reservedCredits)
    ) {
      logger?.warn(
        {
          eventType: "apptweak.credit_accounting_unresolved",
          applicationId: run.applicationId,
          runId: run.id,
          connectionId: connection.id,
          creditsCharged: outcome.creditsCharged,
        },
        "Further AppTweak collection blocked pending credit accounting review",
      );
    }
    if (!outcome.success || !outcome.result)
      throw new NonRetryableAgentError(
        outcome.errorCode ?? "apptweak.invalid_response",
        { cause: providerError },
      );
    const result = outcome.result;

    const createdAt = now();
    const resultDigest = canonicalSha256(result);
    const evidenceId = deterministicUuid(
      `apptweak-keyword-metrics:${run.id}:${resultDigest}`,
    );
    const expiresAt = new Date(
      Date.parse(result.observedAt) +
        input.freshnessDays * 24 * 60 * 60 * 1_000,
    ).toISOString();
    const evidenceContent = AsoKeywordMetricsEvidenceContentSchema.parse({
      kind: "aso_keyword_metrics",
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "apptweak_api",
      untrusted: true,
      country: result.country,
      language: result.language,
      device: result.device,
      metrics: result.metrics,
      creditsCharged: result.creditsCharged,
      maximumCredits: result.maximumCredits,
      confidence: CONFIDENCE,
    });
    const contentSha256 = canonicalSha256(evidenceContent);
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt: createdAt.toISOString(),
      createdBy: ACTOR,
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: SOURCE_URL,
          observedAt: result.observedAt,
          contentSha256,
          revision: `${appTweakKeywordMetricsAdapterRevision}:${resultDigest}`,
        },
      ],
      source: "aso:apptweak:keyword_metrics",
      observedAt: result.observedAt,
      content: evidenceContent as JsonValue,
      contentSha256,
      confidence: CONFIDENCE,
      sensitivity: "public",
      artifactId: null,
      expiresAt,
    });

    await dependencies.evidence.record(evidence);
    const snapshot = await dependencies.lifecycle.snapshot(run.applicationId);
    const existingById = new Map(
      snapshot.observations.map((item) => [item.id, item]),
    );
    const observationIds: string[] = [];
    for (const metric of result.metrics) {
      const observation = ObservationSchema.parse({
        id: deterministicUuid(
          `apptweak-keyword-observation:${evidenceId}:${metric.keyword}`,
        ),
        applicationId: run.applicationId,
        observedAt: result.observedAt,
        sourceType: "web",
        statement: observationStatement(result, metric),
        evidenceIds: [evidenceId],
        confidence: CONFIDENCE,
        expiresAt,
      });
      const existing = existingById.get(observation.id);
      if (
        existing &&
        canonicalSha256(existing) !== canonicalSha256(observation)
      ) {
        throw new NonRetryableAgentError(
          `Observation ${observation.id} already exists with different content`,
        );
      }
      if (!existing)
        await dependencies.lifecycle.createObservation(observation);
      observationIds.push(observation.id);
    }

    await progress({
      stage: "apptweak_keyword_metrics_recorded",
      evidenceId,
      observationCount: observationIds.length,
      creditsCharged: result.creditsCharged,
      maximumCredits: result.maximumCredits,
    });
    return {
      evidenceId,
      observationIds,
      expiresAt,
      creditsCharged: result.creditsCharged,
      maximumCredits: result.maximumCredits,
    } satisfies JsonValue;
  };
}

export function registerAppTweakKeywordMetricsCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  runtime.register(
    appTweakKeywordMetricsCapability,
    createAppTweakKeywordMetricsHandler({
      connections,
      credits: new PostgresAppTweakCreditStore(database.sql),
      timeoutMs,
      evidence: new PostgresEvidenceStore(database.sql),
      lifecycle: new PostgresLifecycleStore(database.sql),
      logger,
      collect: async (connection, input) => {
        return createClientForConnection(
          connection,
          environment,
          timeoutMs,
          logger.child({
            applicationId: connection.applicationId,
            companyId: connection.companyId,
            actor: ACTOR,
          }),
        ).collect(input);
      },
    }),
  );
}

function createClientForConnection(
  connection: { secretRef: string | null },
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
): AppTweakKeywordMetricsClient {
  if (!connection.secretRef) {
    throw new AppTweakError(
      "AppTweak connection has no API-key secret reference",
      "configuration",
      false,
      true,
      0,
    );
  }
  try {
    const secret = resolveSecret(environment, {
      name: connection.secretRef,
    }).reveal();
    return new AppTweakKeywordMetricsClient(
      secret,
      timeoutMs,
      fetch,
      logger.child({ component: "apptweak-keyword-metrics" }),
    );
  } catch (error) {
    if (error instanceof SecretResolutionError) {
      throw new AppTweakError(
        "AppTweak API-key secret cannot be resolved",
        "configuration",
        false,
        true,
        0,
        { cause: error },
      );
    }
    throw error;
  }
}

function assertAuthorizedConnection(
  run: { applicationId: string; companyId: string },
  connection: {
    applicationId: string | null;
    companyId: string;
    scope: string;
    provider: string;
    enabled: boolean;
    health: { status: string };
    capabilities: readonly string[];
    grantedScopes: readonly string[];
    accountIdentity: string;
  },
  input: CollectionInput,
): void {
  if (
    connection.scope !== "application" ||
    connection.applicationId !== run.applicationId ||
    connection.companyId !== run.companyId
  ) {
    throw new NonRetryableAgentError(
      "AppTweak connection does not match run application scope",
    );
  }
  if (connection.provider !== appTweakProvider) {
    throw new NonRetryableAgentError(
      "Integration connection provider is not AppTweak",
    );
  }
  if (!connection.enabled || connection.health.status !== "healthy") {
    throw new NonRetryableAgentError(
      "AppTweak connection is not enabled and healthy",
    );
  }
  if (!connection.capabilities.includes(appTweakKeywordMetricsCapability)) {
    throw new NonRetryableAgentError(
      "AppTweak connection lacks keyword-metrics capability",
    );
  }
  if (!connection.grantedScopes.includes(appTweakKeywordMetricsReadScope)) {
    throw new NonRetryableAgentError(
      "AppTweak connection lacks keyword-metrics read scope",
    );
  }
  if (connection.accountIdentity !== input.accountIdentity) {
    throw new NonRetryableAgentError("AppTweak account identity mismatch");
  }
}

function observationStatement(
  result: AppTweakKeywordMetricsResult,
  metric: AppTweakKeywordMetricsResult["metrics"][number],
): string {
  const values = [
    valueText("volume", metric.volume),
    valueText("search popularity", metric.searchPopularity),
    valueText("difficulty", metric.difficulty),
    valueText("results", metric.results),
  ].filter((value): value is string => value !== null);
  const details =
    values.length > 0 ? values.join(", ") : "no metric data returned";
  return `AppTweak source claim for keyword "${metric.keyword}" (${result.device}, ${result.country}/${result.language}): ${details}.`;
}

function valueText(
  name: string,
  point: { value: number | null } | null,
): string | null {
  if (!point) return null;
  return `${name} ${point.value === null ? "no_data" : String(point.value)}`;
}
