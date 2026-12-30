import type { IntegrationConnection, Run } from "@lantern/company-model";
import { describe, expect, it, vi } from "vitest";
import {
  createMarketingConnectionGrantResolver,
  type EveAgentRegistration,
} from "../src/index.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";

const context = {
  schemaVersion: "1.0.0" as const,
  companyId: "44444444-4444-4444-8444-444444444444",
  createdAt: "2026-10-03T08:00:00.000Z",
  createdBy: { kind: "human" as const, id: "operator" },
  traceId: applicationId,
  causationId: null,
  correlationId: null,
  provenance: [],
};
const run: Run = {
  ...context,
  type: "run",
  role: "researcher",
  status: "running",
  input: {},
  parentRunId: null,
  startedAt: context.createdAt,
  completedAt: null,
  id: "33333333-3333-4333-8333-333333333333",
  applicationId,
  capability: "marketing.research",
};

const researcher: EveAgentRegistration = {
  capability: run.capability,
  agentId: "researcher",
  agentRevision: "v1",
  model: "fixture",
  modelClass: "default",
  estimatedCostMicros: 0,
  inputMicrosPerMillionTokens: 0,
  outputMicrosPerMillionTokens: 0,
  connectionGrants: [],
  toolGrants: ["unifapi.public_data"],
};

function connection(
  overrides: Partial<IntegrationConnection> = {},
): IntegrationConnection {
  return {
    ...context,
    type: "integration_connection",
    displayName: "Public market research",
    accountIdentity: "public-data",
    manifestRevision: "1.0.0",
    lastCheckedAt: null,
    updatedAt: context.createdAt,
    health: { status: "unchecked", code: null, message: null, retryAt: null },
    id: connectionId,
    applicationId,
    scope: "application",
    provider: "unifapi",
    capabilities: ["market.research.public_data"],
    grantedScopes: ["unifapi.public_data.read"],
    secretRef: "UNIFAPI_API_KEY",
    enabled: true,
    ...overrides,
  };
}

describe("createMarketingConnectionGrantResolver", () => {
  it("grants only enabled, exact-scope UnifAPI connections visible to the run", async () => {
    const list = vi.fn(async () => [
      connection(),
      connection({
        id: "44444444-4444-4444-8444-444444444444",
        enabled: false,
      }),
      connection({
        id: "55555555-5555-4555-8555-555555555555",
        scope: "portfolio",
        applicationId: null,
      }),
      connection({
        id: "66666666-6666-4666-8666-666666666666",
        provider: "other",
      }),
      connection({
        id: "77777777-7777-4777-8777-777777777777",
        grantedScopes: [],
      }),
    ]);
    const resolve = createMarketingConnectionGrantResolver({ list });
    await expect(resolve(run, researcher)).resolves.toEqual([connectionId]);
    expect(list).toHaveBeenCalledWith(applicationId);
  });

  it("does not inspect connections for a role lacking the billed tool grant", async () => {
    const list = vi.fn(async () => [connection()]);
    const resolve = createMarketingConnectionGrantResolver({ list });
    await expect(
      resolve(run, { ...researcher, toolGrants: ["memory_recall"] }),
    ).resolves.toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });
});
