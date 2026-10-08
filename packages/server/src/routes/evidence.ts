import { randomUUID } from "node:crypto";
import { Router } from "express";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import { ApplicationIdSchema } from "@lantern/contracts";
import { isReservedEvidenceSource } from "@lantern/core";
import {
  canonicalJson,
  canonicalSha256,
  MAX_EVIDENCE_CONTENT_BYTES,
  PostgresEvidenceStore,
  type DatabaseClient,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { z } from "zod";
import { operatorFrom } from "../http.js";

const EvidenceInput = z
  .object({
    source: z.string().min(1).max(2_000),
    observedAt: z.iso.datetime(),
    content: z.json(),
    confidence: z.number().min(0).max(1),
    sensitivity: z.enum(["public", "internal", "confidential", "restricted"]),
    artifactId: z.uuid().nullable().optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
  })
  .superRefine((input, context) => {
    if (
      Buffer.byteLength(canonicalJson(input.content)) >
      MAX_EVIDENCE_CONTENT_BYTES
    ) {
      context.addIssue({
        code: "custom",
        path: ["content"],
        message: `Evidence content exceeds ${String(MAX_EVIDENCE_CONTENT_BYTES)} bytes`,
      });
    }
  });

export function createEvidenceRouter(
  database: DatabaseClient,
  audit: AuditRecorder,
): Router {
  const router = Router({ mergeParams: true });
  const store = new PostgresEvidenceStore(database.sql);
  router.get<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    response.json({ evidence: await store.list(applicationId) });
  });
  router.post<{ applicationId: string }>("/", async (request, response) => {
    const applicationId = ApplicationIdSchema.parse(
      request.params.applicationId,
    );
    const input = EvidenceInput.parse(request.body);
    // Some sources are read by their consumers as service facts, so a generic
    // attributed write must not be able to mint one. Each reserved source has a
    // dedicated producer that establishes its own provenance.
    if (isReservedEvidenceSource(input.source)) {
      await audit({
        eventType: "evidence.reserved_source_rejected",
        level: "warn",
        message: "Generic evidence write refused for dedicated producer source",
        applicationId,
        actor: { kind: "human", id: operatorFrom(response).id },
        metadata: { source: input.source },
      });
      response.status(403).json({ error: "reserved_evidence_source" });
      return;
    }
    const applications = await database.sql<Array<{ company_id: string }>>`
      SELECT company_id FROM applications WHERE id = ${applicationId}
    `;
    const companyId = applications[0]?.company_id;
    if (!companyId) {
      response.status(404).json({ error: "application_not_found" });
      return;
    }
    const now = new Date().toISOString();
    const contentSha256 = canonicalSha256(input.content);
    const operator = operatorFrom(response);
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: randomUUID(),
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: operator.id },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          kind: "human",
          source: "operator-api",
          observedAt: now,
          contentSha256,
          revision: null,
        },
      ],
      ...input,
      contentSha256,
      artifactId: input.artifactId ?? null,
      expiresAt: input.expiresAt ?? null,
    });
    const stored = await store.record(evidence);
    await audit({
      eventType: "evidence.recorded",
      message: "Evidence recorded",
      applicationId,
      metadata: { evidenceId: stored.id, source: stored.source },
    });
    response.status(201).json(stored);
  });
  return router;
}
