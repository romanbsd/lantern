import { collectPublicPlayApp } from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type Evidence,
  type JsonValue,
} from "@lantern/company-model";
import { publicPlayEvidenceCapability } from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresPlatformEmergencyStopStore,
  type DatabaseClient,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import {
  loadApplicationExecutionState,
  type ApplicationExecutionState,
} from "./application-execution-state.js";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

export function createPublicPlayCollectionHandler(deps: {
  loadApplication: (id: string) => Promise<ApplicationExecutionState | null>;
  isStopped: () => Promise<boolean>;
  evidence: Pick<PostgresEvidenceStore, "get" | "record">;
  collect: typeof collectPublicPlayApp;
  logger: LanternLogger;
}): AgentCapabilityHandler {
  return async ({ run, isCancellationRequested }) => {
    const state = await deps.loadApplication(run.applicationId);
    if (
      state?.companyId !== run.companyId ||
      state.status !== "active" ||
      !state.controls.externalActionsEnabled ||
      (await deps.isStopped()) ||
      (await isCancellationRequested())
    ) {
      throw new NonRetryableAgentError(
        "Public Play collection is disabled by application controls",
      );
    }
    const packageName = state.configuration.stores.googlePlayPackage;
    if (!packageName)
      throw new NonRetryableAgentError("Google Play package is missing");
    const id = deterministicUuid(`${run.applicationId}:${run.id}:public-play`);
    const existing = await deps.evidence.get(run.applicationId, id);
    if (existing)
      return { evidenceId: existing.id, signalSha256: existing.contentSha256 };
    let content: Awaited<ReturnType<typeof collectPublicPlayApp>>;
    try {
      content = await deps.collect(packageName);
    } catch (error) {
      const name = error instanceof Error ? error.name : "Unknown";
      const code =
        name === "NotFoundError"
          ? "not_found"
          : name === "RateLimitError"
            ? "rate_limited"
            : name === "SpecError"
              ? "parse_failed"
              : "unavailable";
      // Upstream parser/HTTP errors can contain provider bodies and review PII.
      const failure = new Error(
        `Public Google Play collection failed (${code})`,
      );
      deps.logger.warn(
        {
          eventType: "google_play_public.collection_failed",
          applicationId: run.applicationId,
          companyId: run.companyId,
          runId: run.id,
          errorCode: `google_play_public.${code}`,
          err: normalizeError(failure),
        },
        "Public Google Play collection failed",
      );
      // Safe reads may use the worker's bounded backoff. Permanent failures stop.
      if (code === "not_found" || code === "parse_failed")
        throw new NonRetryableAgentError(failure.message);
      throw failure;
    }
    const observedAt = new Date().toISOString();
    const contentSha256 = canonicalSha256(content);
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt: observedAt,
      createdBy: { kind: "service", id: "public-play-collector" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: "google-play-public",
          observedAt,
          contentSha256,
          revision: "google-play-scraper@1.4.1",
        },
      ],
      source: `google-play-public:${packageName}:us:en`,
      observedAt,
      content: content as JsonValue,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    await deps.evidence.record(evidence);
    deps.logger.info(
      {
        eventType: "google_play_public.collection_completed",
        applicationId: run.applicationId,
        companyId: run.companyId,
        runId: run.id,
        evidenceId: id,
        reviewCount: content.reviews.length,
      },
      "Public Google Play evidence recorded",
    );
    return { evidenceId: id, signalSha256: contentSha256 };
  };
}

export function registerPublicPlayCollection(
  runtime: AgentWorkerRuntime,
  db: DatabaseClient,
  logger: LanternLogger,
) {
  runtime.register(
    publicPlayEvidenceCapability,
    createPublicPlayCollectionHandler({
      loadApplication: (id) => loadApplicationExecutionState(db, id),
      isStopped: () =>
        new PostgresPlatformEmergencyStopStore(db.sql).isStopped(),
      evidence: new PostgresEvidenceStore(db.sql),
      collect: collectPublicPlayApp,
      logger,
    }),
  );
}
