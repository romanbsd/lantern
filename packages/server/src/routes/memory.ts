import { createHash } from "node:crypto";
import { Router, type Request, type Response } from "express";
import {
  RecallBodySchema,
  RememberBodySchema,
  deterministicUuid,
  type RememberBody,
} from "@lantern/agent-runtime";
import type { EveRunBinding } from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import type { MemoryRecord } from "@lantern/company-model";
import {
  MemoryPolicyError,
  boundedRecalledMemory,
  type CompanyMemory,
} from "@lantern/memory";

export function createMemoryRouter(options: {
  lookupBinding(sessionId: string): Promise<EveRunBinding | null>;
  companyIdForApplication(applicationId: string): Promise<string | null>;
  recall: CompanyMemory["recall"];
  requireEvidence(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<void>;
  retain: CompanyMemory["retain"];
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
    const memories = boundedRecalledMemory(await options.recall(query));
    response.json({ memories });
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
        response.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  return router;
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
  const sessionId = request.header("x-eve-session-id")?.trim() ?? "";
  if (!sessionId) {
    response.status(401).json({ error: "unauthorized" });
    return null;
  }
  const binding = await options.lookupBinding(sessionId);
  if (
    binding?.status !== "active" ||
    !binding.toolGrants.includes(input.grant)
  ) {
    response.status(403).json({ error: "forbidden" });
    return null;
  }
  const companyId = await options.companyIdForApplication(
    binding.applicationId,
  );
  if (!companyId) {
    response.status(403).json({ error: "forbidden" });
    return null;
  }
  return { sessionId, binding, companyId };
}
