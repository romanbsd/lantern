import { createHash, randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import {
  RecallBodySchema,
  RememberBodySchema,
  deterministicUuid,
  type RememberBody,
} from "@lantern/agent-runtime";
import {
  MemoryRecallAssessmentRequestSchema,
  type EveRunBinding,
} from "@lantern/contracts";
import {
  MemoryRecallAssessmentConflictError,
  MemoryRecallEventNotFoundError,
  MemoryRecallQualityInvariantError,
  MemoryRecallRequestConflictError,
} from "@lantern/db";
import { canonicalSha256 } from "@lantern/core";
import type { MemoryRecord } from "@lantern/company-model";
import {
  MemoryPolicyError,
  boundedRecalledMemory,
  type CompanyMemory,
  type MeasuredMemoryRecall,
} from "@lantern/memory";
import type { LanternLogger } from "@lantern/observability";
import type { MemoryRecallQualityService } from "../memory-recall-quality-service.js";
import { requireActiveEveSession } from "./eve-session.js";

export function createMemoryRouter(options: {
  lookupBinding(sessionId: string): Promise<EveRunBinding | null>;
  companyIdForApplication(applicationId: string): Promise<string | null>;
  recall: CompanyMemory["recall"];
  recallWithDiagnostics?: (
    query: Parameters<CompanyMemory["recall"]>[0],
  ) => Promise<MeasuredMemoryRecall>;
  quality?: Pick<MemoryRecallQualityService, "record" | "assess">;
  requireEvidence(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<void>;
  retain: CompanyMemory["retain"];
  logger?: LanternLogger;
  now?: () => Date;
}): Router {
  const router = Router();
  const now = options.now ?? (() => new Date());

  router.post("/recall", async (request, response) => {
    const session = await requireEveMemorySession(request, response, options, {
      grant: "memory_recall",
    });
    if (!session) return;
    const body = RecallBodySchema.parse(request.body);
    const query = {
      companyId: session.companyId,
      applicationId: session.binding.applicationId,
      includeCompanyMemory: false,
      permittedSensitivity: ["public", "internal"] as const,
      limit: body.limit ?? 20,
      ...(body.text ? { text: body.text } : {}),
      ...(body.fromIds?.length ? { fromIds: body.fromIds } : {}),
      ...(body.intent ? { intent: body.intent } : {}),
    };
    const recalled = options.recallWithDiagnostics
      ? await options.recallWithDiagnostics(query)
      : await fallbackMeasuredRecall(options.recall, query);
    const memories = boundedRecalledMemory(recalled.memories);
    const recallEvent = options.quality
      ? await options.quality.record({
          companyId: session.companyId,
          applicationId: session.binding.applicationId,
          runId: session.binding.runId,
          requestId: body.requestId ?? randomUUID(),
          query: body,
          intent: body.intent ?? null,
          diagnostics: recalled.diagnostics,
          returnedMemoryIds: memories.map((memory) => memory.id),
          observedAt: now().toISOString(),
        })
      : null;
    response.json({
      ...(recallEvent ? { recallEventId: recallEvent.id } : {}),
      memories,
    });
  });

  router.post("/recall/assessment", async (request, response) => {
    const session = await requireEveMemorySession(request, response, options, {
      grant: "memory_recall",
    });
    if (!session) return;
    if (!options.quality) {
      response.status(503).json({ error: "memory recall quality unavailable" });
      return;
    }
    try {
      const assessment = await options.quality.assess({
        applicationId: session.binding.applicationId,
        evaluatorId: session.binding.agentId,
        request: MemoryRecallAssessmentRequestSchema.parse(request.body),
        createdAt: now().toISOString(),
      });
      response.json({ assessment });
    } catch (error) {
      if (error instanceof MemoryRecallEventNotFoundError) {
        response.status(404).json({ error: error.message });
        return;
      }
      if (
        error instanceof MemoryRecallRequestConflictError ||
        error instanceof MemoryRecallAssessmentConflictError
      ) {
        response.status(409).json({ error: error.message });
        return;
      }
      if (error instanceof MemoryRecallQualityInvariantError) {
        response.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  router.post("/remember", async (request, response) => {
    const session = await requireEveMemorySession(request, response, options, {
      grant: "memory_remember",
    });
    if (!session) return;
    const body = RememberBodySchema.parse(request.body);
    const createdAt = now().toISOString();
    const record = {
      id: rememberedMemoryId(session.binding.runId, body),
      type: "memory_record",
      schemaVersion: "1.0.0",
      companyId: session.companyId,
      applicationId: session.binding.applicationId,
      createdAt,
      createdBy: { kind: "agent", id: session.binding.agentId },
      traceId: session.binding.runId,
      causationId: session.binding.runId,
      correlationId: session.binding.runId,
      provenance: [
        {
          kind: "tool",
          source: `eve-session:${session.sessionId}`,
          observedAt: createdAt,
          contentSha256: createHash("sha256")
            .update(body.content)
            .digest("hex"),
          revision: session.binding.agentRevision,
        },
      ],
      memoryClass: body.memoryClass,
      scope: "application",
      scopeId: session.binding.applicationId,
      sensitivity: "internal",
      content: body.content,
      confidence: body.confidence,
      validFrom: createdAt,
      validUntil: null,
      evidenceIds: body.evidenceIds,
      supersedesId: null,
      invalidatedAt: null,
    } satisfies MemoryRecord;
    try {
      // Evidence is gated on existence in the application scope only: this
      // facade runs inside the same Lantern service as the run, so a live
      // session with the memory_remember grant is already trusted with app
      // evidence IDs it observed in turn context. Company-scoped evidence is
      // deliberately excluded (fail closed) by requireEvidence.
      await options.requireEvidence(
        session.binding.applicationId,
        body.evidenceIds,
      );
      const retained = await options.retain(record);
      options.logger?.info(
        {
          eventType: "memory.remembered",
          applicationId: session.binding.applicationId,
          companyId: session.companyId,
          memoryId: retained.id,
          memoryClass: retained.memoryClass,
          agentId: session.binding.agentId,
          runId: session.binding.runId,
          evidenceCount: body.evidenceIds.length,
        },
        "Memory record retained",
      );
      response.json({
        memory: {
          id: retained.id,
          memoryClass: retained.memoryClass,
          content: retained.content,
        },
      });
    } catch (error) {
      if (
        error instanceof MemoryPolicyError ||
        (error instanceof Error && error.name === "EvidenceNotFoundError")
      ) {
        options.logger?.warn(
          {
            eventType: "memory.remember_rejected",
            applicationId: session.binding.applicationId,
            companyId: session.companyId,
            agentId: session.binding.agentId,
            runId: session.binding.runId,
            reasonCode:
              error instanceof MemoryPolicyError
                ? "memory_policy_rejected"
                : "evidence_not_found",
          },
          "Memory record retention was rejected",
        );
        response.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  return router;
}

async function fallbackMeasuredRecall(
  recall: CompanyMemory["recall"],
  query: Parameters<CompanyMemory["recall"]>[0],
): Promise<MeasuredMemoryRecall> {
  const memories = await recall(query);
  const ids = memories.map((memory) => memory.id);
  return {
    memories,
    diagnostics: {
      backend: "postgres",
      candidateIds: ids,
      returnedIds: ids,
    },
  };
}

export function rememberedMemoryId(
  runId: string,
  input: Pick<RememberBody, "content" | "memoryClass" | "evidenceIds">,
): string {
  return deterministicUuid(
    `${runId}:remember:${canonicalSha256({
      content: input.content,
      memoryClass: input.memoryClass,
      evidenceIds: input.evidenceIds,
    })}`,
  );
}

async function requireEveMemorySession(
  request: Request,
  response: Response,
  options: {
    lookupBinding(sessionId: string): Promise<EveRunBinding | null>;
    companyIdForApplication(applicationId: string): Promise<string | null>;
  },
  input: { grant: "memory_recall" | "memory_remember" },
): Promise<{
  sessionId: string;
  binding: EveRunBinding;
  companyId: string;
} | null> {
  const active = await requireActiveEveSession(
    request,
    response,
    options,
    input.grant,
  );
  if (!active) return null;
  const { sessionId, binding } = active;
  const companyId = await options.companyIdForApplication(
    binding.applicationId,
  );
  if (!companyId) {
    response.status(403).json({ error: "forbidden" });
    return null;
  }
  return { sessionId, binding, companyId };
}
