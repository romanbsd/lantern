import type { Evidence, JsonValue, Run } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  UnifapiSeoSerpResultSchema,
  type UnifapiSeoSerpResult,
} from "@lantern/adapters";
import {
  MarketClaimEvidenceContentSchema,
  ObservationSchema,
  unifapiPublicDataTool,
  unifapiSerpEvidenceSource,
  type BilledToolCall,
  type Observation,
  type BilledToolEvidenceProjectionInput,
  type BilledToolEvidenceReceipt,
} from "@lantern/contracts";
import { canonicalSha256, type LifecycleSnapshot } from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import type { BilledToolSession } from "./billed-tool-call-service.js";

export type UnifapiSerpEvidenceProjection = {
  evidenceIds: readonly string[];
  observationIds: readonly string[];
  skippedResultCount: number;
};

export class UnifapiSerpEvidenceProjector {
  constructor(
    private readonly calls: {
      requireSuccessful(
        session: BilledToolSession,
        callId: string,
      ): Promise<BilledToolCall>;
    },
    private readonly runs: {
      get(applicationId: string, runId: string): Promise<Run | null>;
    },
    private readonly evidence: {
      record(value: Evidence): Promise<Evidence>;
    },
    private readonly lifecycle: {
      snapshot(applicationId: string): Promise<LifecycleSnapshot>;
      createObservation(
        value: Observation,
        options: { idempotent: true },
      ): Promise<Observation>;
    },
    private readonly logger: LanternLogger,
    private readonly receipts: {
      record(
        input: BilledToolEvidenceProjectionInput,
      ): Promise<BilledToolEvidenceReceipt>;
    },
  ) {}

  async project(
    session: BilledToolSession,
    callId: string,
  ): Promise<UnifapiSerpEvidenceProjection> {
    try {
      return await this.projectCanonical(session, callId);
    } catch (error) {
      this.logger.warn(
        {
          eventType: "unifapi.serp.evidence_projection_failed",
          applicationId: session.binding.applicationId,
          runId: session.binding.runId,
          actor: { kind: "agent", id: session.binding.agentId },
          err: normalizeError(error),
        },
        "UnifAPI evidence projection failed; provider output must not be replayed",
      );
      throw error;
    }
  }

  private async projectCanonical(
    session: BilledToolSession,
    callId: string,
  ): Promise<UnifapiSerpEvidenceProjection> {
    const call = await this.calls.requireSuccessful(session, callId);
    if (call.toolId !== unifapiPublicDataTool) {
      throw new Error("Billed result is not UnifAPI public data");
    }
    const result = UnifapiSeoSerpResultSchema.parse(
      call.outcome?.kind === "success" ? call.outcome.result : null,
    );
    const run = await this.runs.get(call.applicationId, call.runId);
    if (run?.applicationId !== session.binding.applicationId) {
      throw new Error("UnifAPI billed call run scope could not be resolved");
    }
    const snapshot = await this.lifecycle.snapshot(call.applicationId);
    const existingObservations = new Map(
      snapshot.observations.map((value) => [value.id, value]),
    );
    const evidenceIds: string[] = [];
    const observationIds: string[] = [];
    const links: BilledToolEvidenceProjectionInput["links"] = [];
    let skippedResultCount = 0;

    for (const [index, item] of result.results.entries()) {
      const sourceUrl = safeSourceUrl(item.url);
      const competitorName =
        item.domain?.trim() ?? (sourceUrl ? new URL(sourceUrl).hostname : "");
      if (!sourceUrl || !competitorName) {
        skippedResultCount += 1;
        continue;
      }
      const identity = `${call.id}:${String(index)}:${sourceUrl}:${String(item.rank ?? "none")}`;
      const evidenceId = deterministicUuid(`${identity}:evidence`);
      const observationId = deterministicUuid(`${identity}:observation`);
      const claim = claimText(result.query, item);
      const content = MarketClaimEvidenceContentSchema.parse({
        kind: "market_claim",
        schemaVersion: "1.0.0",
        epistemicStatus: "source_claim",
        competitorName: competitorName.slice(0, 200),
        productName: null,
        claim,
        sourceUrl,
        sourceTitle: item.title?.slice(0, 500) ?? null,
        sourcePublishedAt: null,
        captureMethod: "unifapi_seo_serp",
        untrusted: true,
      });
      const contentSha256 = canonicalSha256(content);
      const expiresAt = new Date(
        Date.parse(result.observedAt) + 30 * 86_400_000,
      ).toISOString();
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt: call.updatedAt,
        createdBy: { kind: "agent", id: session.binding.agentId },
        traceId: run.traceId,
        causationId: call.id,
        correlationId: run.correlationId ?? run.id,
        provenance: [
          {
            kind: "tool",
            source: "https://api.unifapi.com/seo/serp",
            observedAt: result.observedAt,
            contentSha256,
            revision: result.providerRequestId,
          },
        ],
        source: unifapiSerpEvidenceSource,
        observedAt: result.observedAt,
        content: content as JsonValue,
        contentSha256,
        confidence: 0.7,
        sensitivity: "public",
        artifactId: null,
        expiresAt,
      });
      const observation = ObservationSchema.parse({
        id: observationId,
        applicationId: run.applicationId,
        observedAt: result.observedAt,
        sourceType: "web",
        statement: `UnifAPI source claim: ${claim}`,
        evidenceIds: [evidenceId],
        confidence: 0.7,
        expiresAt,
      });
      await this.evidence.record(evidence);
      const existing = existingObservations.get(observation.id);
      if (
        existing &&
        canonicalSha256(existing) !== canonicalSha256(observation)
      ) {
        throw new Error(
          `Observation ${observation.id} has conflicting content`,
        );
      }
      if (!existing)
        await this.lifecycle.createObservation(observation, {
          idempotent: true,
        });
      evidenceIds.push(evidenceId);
      observationIds.push(observationId);
      links.push({
        evidenceId,
        observationId,
        evidenceSha256: contentSha256,
        observationSha256: canonicalSha256(observation),
      });
    }

    await this.receipts.record({
      applicationId: call.applicationId,
      billedToolCallId: call.id,
      links,
      skippedResultCount,
    });

    this.logger.info(
      {
        eventType: "unifapi.serp.evidence_projected",
        actor: { kind: "agent", id: session.binding.agentId },
        applicationId: call.applicationId,
        runId: call.runId,
        billedToolCallId: call.id,
        providerRequestId: result.providerRequestId,
        evidenceCount: evidenceIds.length,
        skippedResultCount,
      },
      "UnifAPI SERP results projected into immutable market evidence",
    );
    return { evidenceIds, observationIds, skippedResultCount };
  }
}

function safeSourceUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function claimText(
  query: string,
  item: UnifapiSeoSerpResult["results"][number],
): string {
  const rank =
    item.rank === null
      ? "an unreported position"
      : `position ${String(item.rank)}`;
  const subject =
    item.title?.trim() ?? item.domain?.trim() ?? "an unnamed result";
  const excerpt = item.snippet?.trim();
  return `${item.paid ? "Paid" : "Organic"} result at ${rank} for query "${query}": ${subject}${excerpt ? ` - ${excerpt}` : ""}`.slice(
    0,
    3_000,
  );
}
