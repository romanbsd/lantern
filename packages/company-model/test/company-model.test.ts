import { describe, expect, it } from "vitest";
import {
  CompanyModelValidationError,
  parseCompanyDefinition,
  parseCompanyEntity,
  type AgentMessage,
  type IntegrationConnection,
  type MemoryRecord,
} from "../src/index.js";

const id = "11111111-1111-4111-8111-111111111111";
const envelope = {
  id,
  schemaVersion: "1.0.0",
  companyId: "22222222-2222-4222-8222-222222222222",
  applicationId: "33333333-3333-4333-8333-333333333333",
  createdAt: "2026-09-02T10:00:00Z",
  createdBy: { kind: "agent", id: "marketing-director" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
} as const;

describe("company model", () => {
  it("validates a transport message with an explicit schema hash", () => {
    const message = parseCompanyDefinition<AgentMessage>("AgentMessage", {
      ...envelope,
      type: "agent_message",
      runId: "55555555-5555-4555-8555-555555555555",
      sender: "marketing-director",
      recipient: "content-strategist",
      kind: "command",
      capability: "content.plan",
      payload: { topic: "safe mushroom cultivation" },
      schemaRef: "https://lantern.local/schemas/content-plan/1.0.0",
      schemaHash: "a".repeat(64),
      idempotencyKey: "content-plan:spore:0001",
      sequence: 0,
      deadline: null,
      replyTo: null,
    });

    expect(message.capability).toBe("content.plan");
    expect(message.sequence).toBe(0);
  });

  it("rejects application-scoped runs without an application", () => {
    expect(() =>
      parseCompanyEntity({
        ...envelope,
        applicationId: null,
        type: "run",
        role: "researcher",
        capability: "research.market",
        status: "queued",
        input: {},
        parentRunId: null,
        startedAt: null,
        completedAt: null,
      }),
    ).toThrow(CompanyModelValidationError);
  });

  it("rejects memory with an invalid confidence instead of silently clipping", () => {
    expect(() =>
      parseCompanyDefinition<MemoryRecord>("MemoryRecord", {
        ...envelope,
        type: "memory_record",
        memoryClass: "semantic",
        scope: "application",
        scopeId: envelope.applicationId,
        sensitivity: "internal",
        content: "A reviewed positioning statement",
        confidence: 1.2,
        validFrom: envelope.createdAt,
        validUntil: null,
        evidenceIds: [],
        supersedesId: null,
        invalidatedAt: null,
      }),
    ).toThrow(/confidence/);
  });

  it("rejects unexpected native adapter fields at the domain boundary", () => {
    expect(() =>
      parseCompanyDefinition("AdapterManifest", {
        ...envelope,
        type: "adapter_manifest",
        adapterId: "payload",
        adapterVersion: "1.0.0",
        adapterType: "service_connector",
        upstream: { source: "payload", revision: "3.60.0", license: "MIT" },
        capabilities: ["content.publish"],
        supportedSchemaVersions: ["1.0.0"],
        secretRefs: ["payload-api-key"],
        allowedDestinations: ["http://cms:3211"],
        riskClasses: [0, 3],
        timeoutMs: 30_000,
        maxAttempts: 3,
        payloadInternalCollectionId: "must-not-leak",
      }),
    ).toThrow(/additional properties/);
  });

  it("requires application binding unless a connection is explicitly portfolio-scoped", () => {
    const base = {
      ...envelope,
      type: "integration_connection",
      provider: "fake-provider",
      displayName: "Fake Provider",
      capabilities: ["marketing.analytics"],
      secretRef: "FAKE_PROVIDER_KEY",
      grantedScopes: ["read"],
      accountIdentity: "account-1",
      manifestRevision: "v1",
      enabled: true,
      health: { status: "unchecked", code: null, message: null, retryAt: null },
      lastCheckedAt: null,
      updatedAt: envelope.createdAt,
    };
    expect(
      parseCompanyDefinition<IntegrationConnection>("IntegrationConnection", {
        ...base,
        scope: "portfolio",
        applicationId: null,
      }).applicationId,
    ).toBeNull();
    expect(() =>
      parseCompanyDefinition("IntegrationConnection", {
        ...base,
        scope: "application",
        applicationId: null,
      }),
    ).toThrow(/applicationId/);
  });
});
