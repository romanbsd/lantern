import type { IntegrationConnection } from "@lantern/company-model";
import {
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectCapability,
  asoConnectMetadataReadScope,
  asoConnectMetadataWriteScope,
  asoConnectProvider,
  asoConnectPublicationCapability,
  asoConnectValidationScope,
} from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import { createAsoConnectIntegrationHealthChecker } from "../src/integration-health.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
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
  provider: asoConnectProvider,
  displayName: "ASO Connect",
  capabilities: [asoConnectCapability],
  secretRef: null,
  grantedScopes: [asoConnectValidationScope],
  accountIdentity: asoConnectAccountIdentity("com.example.spore"),
  manifestRevision: asoConnectAdapterRevision,
  enabled: true,
  health: { status: "unchecked", code: null, message: null, retryAt: null },
  lastCheckedAt: null,
  updatedAt: "2026-09-09T10:00:00Z",
};

describe("ASO Connect health policy", () => {
  it.each([
    ["unpinned", { manifestRevision: "main" }, "configuration"],
    ["portfolio", { scope: "portfolio" }, "configuration"],
    ["missing capability", { capabilities: [] }, "configuration"],
    [
      "invalid account identity",
      { accountIdentity: "apps/123" },
      "configuration",
    ],
    ["missing validation scope", { grantedScopes: [] }, "authorization_scope"],
    [
      "read grant without credentials",
      {
        grantedScopes: [asoConnectValidationScope, asoConnectMetadataReadScope],
      },
      "configuration",
    ],
    [
      "credentials without read grant",
      { secretRef: "ASC_SECRET" },
      "configuration",
    ],
  ])("refuses %s before subprocess access", async (_name, patch, kind) => {
    const checker = createAsoConnectIntegrationHealthChecker({
      environment: {},
      command: "/not/invoked",
      timeoutMs: 1_000,
    });
    await expect(
      checker(
        { ...connection, ...patch } as IntegrationConnection,
        applicationId,
      ),
    ).rejects.toMatchObject({ kind });
  });

  it("reports a missing adapter command as configuration failure", async () => {
    const checker = createAsoConnectIntegrationHealthChecker({
      environment: {},
      timeoutMs: 1_000,
    });
    await expect(checker(connection, applicationId)).rejects.toMatchObject({
      kind: "configuration",
    });
  });

  it("fails closed when a credentialed read secret cannot be resolved", async () => {
    const checker = createAsoConnectIntegrationHealthChecker({
      environment: {},
      command: "/not/invoked",
      timeoutMs: 1_000,
    });
    await expect(
      checker(
        {
          ...connection,
          secretRef: "MISSING_ASC_SECRET",
          grantedScopes: [
            asoConnectValidationScope,
            asoConnectMetadataReadScope,
          ],
        },
        applicationId,
      ),
    ).rejects.toMatchObject({ kind: "configuration" });
  });

  it("requires read, validation, write, and credentials for publication", async () => {
    const checker = createAsoConnectIntegrationHealthChecker({
      environment: {},
      command: "/not/invoked",
      timeoutMs: 1_000,
    });
    await expect(
      checker(
        {
          ...connection,
          capabilities: [asoConnectPublicationCapability],
          grantedScopes: [
            asoConnectValidationScope,
            asoConnectMetadataReadScope,
          ],
        },
        applicationId,
      ),
    ).rejects.toMatchObject({ kind: "authorization_scope" });
    await expect(
      checker(
        {
          ...connection,
          capabilities: [asoConnectPublicationCapability],
          secretRef: "MISSING_ASC_SECRET",
          grantedScopes: [
            asoConnectValidationScope,
            asoConnectMetadataReadScope,
            asoConnectMetadataWriteScope,
          ],
        },
        applicationId,
      ),
    ).rejects.toMatchObject({ kind: "configuration" });
  });
});
