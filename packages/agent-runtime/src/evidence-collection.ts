import type { Evidence, JsonValue } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  PageSpeedCollector,
  PageSpeedCollectorError,
  type PageSpeedEvidence,
  type PageSpeedStrategy,
} from "@lantern/adapters";
import { ApplicationConfigurationSchema } from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  type DatabaseClient,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { z } from "zod";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

export const pageSpeedEvidenceCapability = "evidence.collect.pagespeed";

const InputSchema = z
  .object({ strategy: z.enum(["mobile", "desktop"]).default("mobile") })
  .strict();

export type PageSpeedEvidenceCollector = {
  collect(url: string, strategy: PageSpeedStrategy): Promise<PageSpeedEvidence>;
};

export type EvidenceCollectionStore = {
  get(applicationId: string, id: string): Promise<Evidence | null>;
  record(evidence: Evidence): Promise<Evidence>;
};

export type ApplicationEvidenceTarget = {
  companyId: string;
  status: string;
  publicHost: string | null;
};

export type EvidenceTargetLoader = (
  applicationId: string,
) => Promise<ApplicationEvidenceTarget | null>;

export function createPageSpeedEvidenceHandler(dependencies: {
  collector: PageSpeedEvidenceCollector;
  evidenceStore: EvidenceCollectionStore;
  loadTarget: EvidenceTargetLoader;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = InputSchema.parse(run.input);
    const evidenceId = deterministicUuid(
      `${run.id}:${pageSpeedEvidenceCapability}:${input.strategy}`,
    );
    const existing = await dependencies.evidenceStore.get(
      run.applicationId,
      evidenceId,
    );
    if (existing) {
      await progress({
        stage: "evidence_reused",
        evidenceId,
        source: existing.source,
      });
      return evidenceOutput(existing, true);
    }
    const target = await dependencies.loadTarget(run.applicationId);
    if (!target) {
      throw new NonRetryableAgentError(
        `Application ${run.applicationId} does not exist`,
      );
    }
    if (target.status !== "active") {
      throw new NonRetryableAgentError(
        `Application ${run.applicationId} is not active`,
      );
    }
    if (!target.publicHost) {
      throw new NonRetryableAgentError(
        `Application ${run.applicationId} has no public host`,
      );
    }
    await progress({
      stage: "provider_collection_started",
      provider: "google-pagespeed-insights",
      strategy: input.strategy,
    });
    let content: PageSpeedEvidence;
    try {
      content = await dependencies.collector.collect(
        `https://${target.publicHost}/`,
        input.strategy,
      );
    } catch (error) {
      dependencies.logger?.warn(
        {
          eventType: "pagespeed.collection_failed",
          applicationId: run.applicationId,
          strategy: input.strategy,
          errorCode:
            error instanceof PageSpeedCollectorError
              ? error.statusCode !== null
                ? `pagespeed.${String(error.statusCode)}`
                : error.retryable
                  ? "pagespeed.retryable"
                  : "pagespeed.permanent"
              : "pagespeed.unavailable",
        },
        "PageSpeed evidence collection failed",
      );
      if (error instanceof PageSpeedCollectorError && !error.retryable) {
        throw new NonRetryableAgentError(error.message, { cause: error });
      }
      throw error;
    }
    const observedAt = content.analyzedAt;
    const createdAt = now().toISOString();
    const contentSha256 = canonicalSha256(content);
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: target.companyId,
      applicationId: run.applicationId,
      createdAt,
      createdBy: { kind: "service", id: "pagespeed-collector" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: "google-pagespeed-insights",
          observedAt,
          contentSha256,
          revision: "v5",
        },
      ],
      source: "google-pagespeed-insights",
      observedAt,
      content: content as unknown as JsonValue,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    const stored = await dependencies.evidenceStore.record(evidence);
    await progress({
      stage: "evidence_recorded",
      evidenceId: stored.id,
      source: stored.source,
      contentSha256: stored.contentSha256,
    });
    return evidenceOutput(stored, false);
  };
}

export function registerEvidenceCollectionCapabilities(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  config: { pageSpeedApiKey?: string; pageSpeedTimeoutMs: number },
  logger: LanternLogger,
): void {
  const evidenceStore = new PostgresEvidenceStore(database.sql);
  runtime.register(
    pageSpeedEvidenceCapability,
    config.pageSpeedApiKey
      ? createPageSpeedEvidenceHandler({
          collector: new PageSpeedCollector(
            config.pageSpeedApiKey,
            config.pageSpeedTimeoutMs,
            fetch,
            logger.child({ component: "pagespeed" }),
          ),
          evidenceStore,
          logger,
          loadTarget: async (applicationId) => {
            const rows = await database.sql<
              Array<{
                company_id: string;
                status: string;
                configuration: unknown;
              }>
            >`
              SELECT application.company_id, application.status,
                     configuration.configuration
                FROM applications application
                JOIN application_configurations configuration
                  ON configuration.application_id = application.id
               WHERE application.id = ${applicationId}
            `;
            const row = rows[0];
            if (!row) return null;
            return {
              companyId: row.company_id,
              status: row.status,
              publicHost: ApplicationConfigurationSchema.parse(
                row.configuration,
              ).publicHost,
            };
          },
        })
      : () =>
          Promise.reject(
            new NonRetryableAgentError(
              "PageSpeed collection is not configured; set LANTERN_PAGESPEED_API_KEY",
            ),
          ),
  );
}

function evidenceOutput(evidence: Evidence, reused: boolean): JsonValue {
  return {
    evidenceId: evidence.id,
    source: evidence.source,
    observedAt: evidence.observedAt,
    contentSha256: evidence.contentSha256,
    reused,
  };
}
