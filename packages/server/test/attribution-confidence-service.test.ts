import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Evidence } from "@lantern/company-model";
import {
  ATTRIBUTION_CONFIDENCE_EVIDENCE_SOURCE,
  AttributionObservationContentSchema,
  EvaluateAttributionConfidenceRequestSchema,
  type AttributionConfidenceAssessment,
  type AttributionSubject,
} from "@lantern/contracts";
import { canonicalSha256, type AttributionConfidenceStore } from "@lantern/db";
import {
  AttributionConfidenceService,
  AttributionEvidenceInvalidError,
  AttributionSubjectNotFoundError,
} from "../src/attribution-confidence-service.js";

const companyId = "22222222-2222-4222-8222-222222222222";
const applicationId = "33333333-3333-4333-8333-333333333333";
const subject = {
  kind: "experiment" as const,
  experimentId: "11111111-1111-4111-8111-111111111111",
};

function evidence(
  role: "action" | "exposure" | "baseline" | "outcome" | "methodology",
  patch: Record<string, unknown> = {},
): Evidence {
  const occurredAt = {
    action: "2026-09-01T00:00:00.000Z",
    exposure: "2026-09-02T00:00:00.000Z",
    baseline: "2026-08-20T00:00:00.000Z",
    outcome: "2026-09-08T00:00:00.000Z",
    methodology: "2026-08-31T00:00:00.000Z",
  }[role];
  const content = AttributionObservationContentSchema.parse({
    schemaVersion: "1.0.0",
    subject,
    role,
    status: "observed",
    occurredAt,
    windowStart: null,
    windowEnd: null,
    identityCoverage: 0.95,
    measurementCoverage: 0.95,
    contamination: "absent",
    ...(role === "baseline" ? { baselineComparable: true } : {}),
    ...(role === "outcome"
      ? { claimKey: "activation", claimDigest: "a".repeat(64) }
      : {}),
    ...(role === "methodology"
      ? {
          designStrength: "randomized_holdout",
          methodologyId: "holdout",
          methodologyVersion: "1.0",
          methodologySupported: true,
          successCriteriaPrecommitted: true,
          sampleRatioMismatch: false,
        }
      : {}),
    ...patch,
  });
  return {
    id: randomUUID(),
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: occurredAt,
    createdBy: { kind: "service", id: "test" },
    traceId: randomUUID(),
    causationId: null,
    correlationId: null,
    provenance: [
      {
        kind: "tool",
        source: `fixture-adapter-${randomUUID()}`,
        observedAt: occurredAt,
        contentSha256: "f".repeat(64),
        revision: "1.0.0",
      },
    ],
    source: ATTRIBUTION_CONFIDENCE_EVIDENCE_SOURCE,
    observedAt: occurredAt,
    content: JSON.parse(JSON.stringify(content)) as Evidence["content"],
    contentSha256: canonicalSha256(content),
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  };
}

class MemoryAssessmentStore implements AttributionConfidenceStore {
  readonly values: AttributionConfidenceAssessment[] = [];
  subjectPresent = true;
  async subjectExists() {
    return this.subjectPresent;
  }
  async create(assessment: AttributionConfidenceAssessment) {
    this.values.push(assessment);
    return { assessment, replayed: false };
  }
  async get(appId: string, id: string) {
    return (
      this.values.find(
        (item) => item.applicationId === appId && item.id === id,
      ) ?? null
    );
  }
  async list(appId: string, requestedSubject: AttributionSubject) {
    return this.values.filter(
      (item) =>
        item.applicationId === appId &&
        JSON.stringify(item.subject) === JSON.stringify(requestedSubject),
    );
  }
}

function harness(records: readonly Evidence[]) {
  const store = new MemoryAssessmentStore();
  const audit = vi.fn(async () => undefined);
  const service = new AttributionConfidenceService(
    { companyId: vi.fn(async () => companyId) },
    {
      get: vi.fn(
        async (_applicationId: string, evidenceId: string) =>
          records.find((record) => record.id === evidenceId) ?? null,
      ),
    },
    store,
    audit,
    () => new Date("2026-09-10T00:00:00.000Z"),
  );
  return { service, store, audit };
}

function request(records: readonly Evidence[]) {
  return EvaluateAttributionConfidenceRequestSchema.parse({
    subject,
    evidenceIds: records.map((record) => record.id).reverse(),
    idempotencyKey: "attribution-test-0001",
    supersedesAssessmentId: null,
  });
}

describe("AttributionConfidenceService", () => {
  it("hydrates canonical evidence, evaluates, persists, and audits identifiers only", async () => {
    const records = [
      evidence("action"),
      evidence("exposure"),
      evidence("baseline"),
      evidence("outcome"),
      evidence("outcome"),
      evidence("methodology"),
    ];
    const { service, store, audit } = harness(records);
    const result = await service.evaluate(
      applicationId,
      request(records),
      "operator-1",
    );
    expect(result.assessment.grade).toBe("strong");
    expect(result.assessment.evidenceIds).toEqual(
      records.map((record) => record.id).sort(),
    );
    expect(store.values).toHaveLength(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "attribution.confidence_evaluated",
        metadata: expect.objectContaining({
          grade: "strong",
          evidenceCount: 6,
        }),
      }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain("claimDigest");
  });

  it("rejects missing subjects before hydrating evidence", async () => {
    const records = [evidence("action")];
    const { service, store } = harness(records);
    store.subjectPresent = false;
    await expect(
      service.evaluate(applicationId, request(records), "operator-1"),
    ).rejects.toBeInstanceOf(AttributionSubjectNotFoundError);
  });

  it("derives the same canonical request identity regardless of citation order", async () => {
    const records = [
      evidence("action"),
      evidence("exposure"),
      evidence("baseline"),
      evidence("outcome"),
      evidence("outcome"),
      evidence("methodology"),
    ];
    const { service } = harness(records);
    const first = await service.evaluate(
      applicationId,
      request(records),
      "operator-1",
    );
    const secondRequest = EvaluateAttributionConfidenceRequestSchema.parse({
      subject,
      evidenceIds: records.map((record) => record.id),
      idempotencyKey: "attribution-test-0002",
    });
    const second = await service.evaluate(
      applicationId,
      secondRequest,
      "operator-1",
    );
    expect(second.assessment.requestSha256).toBe(
      first.assessment.requestSha256,
    );
  });

  it.each([
    [
      "cross-application",
      (record: Evidence) => ({ ...record, applicationId: randomUUID() }),
    ],
    [
      "unrelated",
      (record: Evidence) => ({
        ...record,
        content: {
          ...(record.content as Record<string, unknown>),
          subject: { kind: "experiment", experimentId: randomUUID() },
        },
      }),
    ],
    [
      "unapproved source",
      (record: Evidence) => ({ ...record, source: "manual" }),
    ],
    [
      "human-authored claim",
      (record: Evidence) => ({
        ...record,
        createdBy: { kind: "human" as const, id: "operator-1" },
      }),
    ],
  ])("rejects %s evidence without persisting", async (_name, mutate) => {
    const invalid = mutate(evidence("action")) as Evidence;
    const { service, store } = harness([invalid]);
    await expect(
      service.evaluate(applicationId, request([invalid]), "operator-1"),
    ).rejects.toBeInstanceOf(AttributionEvidenceInvalidError);
    expect(store.values).toHaveLength(0);
  });
});
