import type { Evidence, JsonValue } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  MarketClaimEvidenceContentSchema,
  MarketClaimInputSchema,
  ObservationSchema,
  marketClaimCapability,
  type Observation,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresEvidenceStore,
  PostgresLifecycleStore,
  type DatabaseClient,
  type LifecycleSnapshot,
} from "@lantern/db";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

const FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1_000;

export type MarketClaimEvidenceStore = {
  record(evidence: Evidence): Promise<Evidence>;
};

export type MarketClaimLifecycleStore = {
  snapshot(applicationId: string): Promise<LifecycleSnapshot>;
  createObservation(observation: Observation): Promise<Observation>;
};

export function createMarketClaimHandler(dependencies: {
  evidenceStore: MarketClaimEvidenceStore;
  lifecycleStore: MarketClaimLifecycleStore;
  loadCompanyId(applicationId: string): Promise<string | null>;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const parsedInput = MarketClaimInputSchema.safeParse(run.input);
    if (!parsedInput.success) {
      throw new NonRetryableAgentError("Market claim input is invalid", {
        cause: parsedInput.error,
      });
    }
    const input = parsedInput.data;
    const createdAt = now();
    const observedAtMs = Date.parse(input.observedAt);
    if (observedAtMs > createdAt.getTime() + FUTURE_CLOCK_SKEW_MS) {
      throw new NonRetryableAgentError(
        "Market claim observedAt cannot be in the future",
      );
    }
    const companyId = await dependencies.loadCompanyId(run.applicationId);
    if (companyId === null) {
      throw new NonRetryableAgentError(
        `Application ${run.applicationId} does not exist`,
      );
    }
    if (companyId !== run.companyId) {
      throw new NonRetryableAgentError(
        "Market claim run company does not match the application scope",
      );
    }

    const evidenceId = deterministicUuid(
      `${run.id}:${marketClaimCapability}:evidence`,
    );
    const observationId = deterministicUuid(
      `${run.id}:${marketClaimCapability}:observation`,
    );
    const expiresAt = new Date(
      observedAtMs + input.freshnessDays * 24 * 60 * 60 * 1_000,
    ).toISOString();
    const content = MarketClaimEvidenceContentSchema.parse({
      kind: "market_claim",
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      competitorName: input.competitorName,
      productName: input.productName,
      claim: input.claim,
      sourceUrl: input.sourceUrl,
      sourceTitle: input.sourceTitle,
      sourcePublishedAt: input.sourcePublishedAt,
      captureMethod: "submitted_reference",
      untrusted: true,
    });
    const contentSha256 = canonicalSha256(content);
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt: createdAt.toISOString(),
      createdBy: run.createdBy,
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: run.createdBy.kind === "human" ? "human" : "tool",
          source: input.sourceUrl,
          observedAt: input.observedAt,
          contentSha256,
          revision: "submitted-reference-v1",
        },
      ],
      source: "market_claim:web",
      observedAt: input.observedAt,
      content: content as JsonValue,
      contentSha256,
      confidence: input.confidence,
      sensitivity: "public",
      artifactId: null,
      expiresAt,
    });
    const product = input.productName ? ` ${input.productName}` : "";
    const observation = ObservationSchema.parse({
      id: observationId,
      applicationId: run.applicationId,
      observedAt: input.observedAt,
      sourceType: "web",
      statement: `Source claim from ${input.competitorName}${product}: ${input.claim}`,
      evidenceIds: [evidenceId],
      confidence: input.confidence,
      expiresAt,
    });

    await progress({
      stage: "market_claim_validated",
      evidenceId,
      observationId,
    });
    const storedEvidence = await dependencies.evidenceStore.record(evidence);
    const snapshot = await dependencies.lifecycleStore.snapshot(
      run.applicationId,
    );
    const existing = snapshot.observations.find(
      (candidate) => candidate.id === observationId,
    );
    if (
      existing &&
      canonicalSha256(existing) !== canonicalSha256(observation)
    ) {
      throw new NonRetryableAgentError(
        `Observation ${observationId} already exists with different content`,
      );
    }
    const storedObservation =
      existing ??
      (await dependencies.lifecycleStore.createObservation(observation));
    await progress({
      stage: "market_claim_recorded",
      evidenceId: storedEvidence.id,
      observationId: storedObservation.id,
      reused: existing !== undefined,
    });
    return {
      evidenceId: storedEvidence.id,
      observationId: storedObservation.id,
      expiresAt,
      sourceUrl: input.sourceUrl,
      reused: existing !== undefined,
    } satisfies JsonValue;
  };
}

export function registerMarketClaimCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
): void {
  runtime.register(
    marketClaimCapability,
    createMarketClaimHandler({
      evidenceStore: new PostgresEvidenceStore(database.sql),
      lifecycleStore: new PostgresLifecycleStore(database.sql),
      loadCompanyId: async (applicationId) => {
        const rows = await database.sql<Array<{ company_id: string }>>`
          SELECT company_id::text
            FROM applications
           WHERE id = ${applicationId}
        `;
        return rows[0]?.company_id ?? null;
      },
    }),
  );
}
