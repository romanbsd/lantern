import type { IntegrationConnection } from "@lantern/company-model";
import {
  googlePlayEditCommitScope,
  googlePlayBundleUploadScope,
  googlePlayListingCollectionCapability,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import { createGooglePlayMcpIntegrationHealthChecker } from "../src/integration-health.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const packageName = "com.example.spore";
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
  provider: googlePlayMcpProvider,
  displayName: "Google Play MCP",
  capabilities: [googlePlayListingCollectionCapability],
  secretRef: "GOOGLE_PLAY_SECRET",
  grantedScopes: [googlePlayPublisherScope],
  accountIdentity: `applications/${packageName}`,
  manifestRevision: googlePlayMcpAdapterRevision,
  enabled: true,
  health: { status: "unchecked", code: null, message: null, retryAt: null },
  lastCheckedAt: null,
  updatedAt: "2026-09-09T10:00:00Z",
};

function checker(environment: NodeJS.ProcessEnv = {}) {
  return createGooglePlayMcpIntegrationHealthChecker({
    environment,
    command: "/not/invoked",
    timeoutMs: 1_000,
    loadConfiguration: vi.fn(async () => ({
      productSummary: "Spore integration fixture",
      packageIdentifiers: {
        iosBundleId: null,
        androidPackageName: packageName,
      },
      stores: { appleAppId: null, googlePlayPackage: packageName },
    })),
  });
}

describe("Google Play MCP health policy", () => {
  it.each([
    ["unpinned adapter", { manifestRevision: "main" }],
    ["portfolio scope", { scope: "portfolio" }],
    ["missing capability", { capabilities: [] }],
    ["missing publisher grant", { grantedScopes: [] }],
    ["missing credential reference", { secretRef: null }],
    ["invalid account identity", { accountIdentity: "packages/spore" }],
  ])("refuses %s before subprocess access", async (_name, patch) => {
    await expect(
      checker()(
        { ...connection, ...patch } as IntegrationConnection,
        applicationId,
      ),
    ).rejects.toMatchObject({ kind: "configuration" });
  });

  it("requires listing-write and commit grants for publication", async () => {
    const publicationConnection = {
      ...connection,
      capabilities: [googlePlayListingPublicationCapability],
    };
    await expect(
      checker()(publicationConnection, applicationId),
    ).rejects.toMatchObject({ kind: "authorization_scope" });
    await expect(
      checker()(
        {
          ...publicationConnection,
          grantedScopes: [
            googlePlayPublisherScope,
            googlePlayListingWriteScope,
          ],
        },
        applicationId,
      ),
    ).rejects.toMatchObject({ kind: "authorization_scope" });
  });

  it("requires bundle, track, and commit grants for release submission", async () => {
    const releaseConnection = {
      ...connection,
      capabilities: [googlePlayReleaseSubmissionCapability],
    };
    await expect(
      checker()(releaseConnection, applicationId),
    ).rejects.toMatchObject({
      kind: "authorization_scope",
    });
    await expect(
      checker()(
        {
          ...releaseConnection,
          grantedScopes: [
            googlePlayPublisherScope,
            googlePlayBundleUploadScope,
            googlePlayTrackWriteScope,
          ],
        },
        applicationId,
      ),
    ).rejects.toMatchObject({ kind: "authorization_scope" });
  });

  it("reports a missing worker command as configuration failure", async () => {
    const health = createGooglePlayMcpIntegrationHealthChecker({
      environment: { GOOGLE_PLAY_SECRET: "secret" },
      timeoutMs: 1_000,
      loadConfiguration: async () => ({
        productSummary: "Spore integration fixture",
        packageIdentifiers: {
          iosBundleId: null,
          androidPackageName: packageName,
        },
        stores: { appleAppId: null, googlePlayPackage: packageName },
      }),
    });
    await expect(health(connection, applicationId)).rejects.toMatchObject({
      kind: "configuration",
    });
  });

  it("exercises the pinned read surface before reporting healthy", async () => {
    const fixture = new URL(
      "../../adapters/test/fixtures/google-play-mcp-stdio.mjs",
      import.meta.url,
    );
    const health = createGooglePlayMcpIntegrationHealthChecker({
      environment: { GOOGLE_PLAY_SECRET: "service-account-json" },
      command: fixture.pathname,
      timeoutMs: 5_000,
      loadConfiguration: async () => ({
        productSummary: "Spore integration fixture",
        packageIdentifiers: {
          iosBundleId: null,
          androidPackageName: packageName,
        },
        stores: { appleAppId: null, googlePlayPackage: packageName },
      }),
    });
    await expect(health(connection, applicationId)).resolves.toBeUndefined();
  });

  it("fails closed before process launch when the worker secret is unavailable", async () => {
    await expect(
      checker()(
        {
          ...connection,
          capabilities: [googlePlayListingPublicationCapability],
          grantedScopes: [
            googlePlayPublisherScope,
            googlePlayListingWriteScope,
            googlePlayEditCommitScope,
          ],
        },
        applicationId,
      ),
    ).rejects.toMatchObject({ kind: "configuration" });
  });

  it("rejects package identity drift before resolving credentials", async () => {
    const health = createGooglePlayMcpIntegrationHealthChecker({
      environment: { GOOGLE_PLAY_SECRET: "secret" },
      command: "/not/invoked",
      timeoutMs: 1_000,
      loadConfiguration: async () => ({
        productSummary: "Spore integration fixture",
        packageIdentifiers: {
          iosBundleId: null,
          androidPackageName: "com.example.other",
        },
        stores: {
          appleAppId: null,
          googlePlayPackage: "com.example.other",
        },
      }),
    });
    await expect(health(connection, applicationId)).rejects.toMatchObject({
      kind: "configuration",
    });
  });
});
