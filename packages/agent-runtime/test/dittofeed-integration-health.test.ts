import type { IntegrationConnection } from "@lantern/company-model";
import {
  dittofeedAdapterRevision,
  lifecycleDeliveryCapability,
  lifecycleDeliveryProvider,
  lifecycleDeliveryScope,
} from "@lantern/contracts";
import { DittofeedApiError } from "@lantern/adapters";
import { describe, expect, it } from "vitest";
import { createDittofeedIntegrationHealthChecker } from "../src/integration-health.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const credentialJson = JSON.stringify({
  baseUrl: "https://dittofeed.example.com",
  apiKey: "api-key-12345678",
});
const connection: IntegrationConnection = {
  id: "22222222-2222-4222-8222-222222222222",
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId: "33333333-3333-4333-8333-333333333333",
  applicationId,
  createdAt: "2026-09-09T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: lifecycleDeliveryProvider,
  displayName: "Dittofeed",
  capabilities: [lifecycleDeliveryCapability],
  secretRef: "DITTOFEED_CREDENTIAL",
  grantedScopes: [lifecycleDeliveryScope],
  accountIdentity: "acct-1",
  manifestRevision: dittofeedAdapterRevision,
  enabled: true,
  health: { status: "unchecked", code: null, message: null, retryAt: null },
  lastCheckedAt: null,
  updatedAt: "2026-09-09T10:00:00Z",
};

function checker(verify: () => Promise<void> = async () => undefined) {
  return createDittofeedIntegrationHealthChecker({
    environment: { DITTOFEED_CREDENTIAL: credentialJson },
    timeoutMs: 1_000,
    verify: verify as never,
  });
}

describe("Dittofeed health policy", () => {
  it.each([
    ["portfolio", { scope: "portfolio" }, "configuration"],
    ["missing capability", { capabilities: [] }, "configuration"],
    ["missing scope", { grantedScopes: [] }, "configuration"],
    ["missing credential", { secretRef: null }, "configuration"],
    ["stale revision", { manifestRevision: "main" }, "configuration"],
  ])("refuses %s before provider access", async (_name, patch, kind) => {
    await expect(
      checker()(
        { ...connection, ...patch } as IntegrationConnection,
        applicationId,
      ),
    ).rejects.toMatchObject({ kind });
  });

  it("maps provider failures to health kinds", async () => {
    await expect(
      checker(() => {
        throw new DittofeedApiError("no", "unauthorized", false);
      })(connection, applicationId),
    ).rejects.toMatchObject({ kind: "authentication" });
    await expect(
      checker(() => {
        throw new DittofeedApiError("slow", "rate_limited", true);
      })(connection, applicationId),
    ).rejects.toMatchObject({ kind: "rate_limit" });
    await expect(
      checker(() => {
        throw new DittofeedApiError("down", "timeout", true);
      })(connection, applicationId),
    ).rejects.toMatchObject({ kind: "outage" });
  });

  it("passes when the provider read succeeds", async () => {
    await expect(checker()(connection, applicationId)).resolves.toBeUndefined();
  });

  it("reports an unresolvable credential as a configuration failure", async () => {
    await expect(
      checker()({ ...connection, secretRef: "MISSING_SECRET" }, applicationId),
    ).rejects.toMatchObject({ kind: "configuration" });
  });
});
