import type {
  Evidence,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import { GooglePlayMcpError } from "@lantern/adapters";
import {
  StoreListingSnapshotSchema,
  googlePlayListingCollectionCapability,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
} from "@lantern/contracts";
import type { StoreListingSnapshotInput } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import { createGooglePlayListingCollectionHandler } from "../src/google-play-listing-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";
const manifestRevision = "mcp-factory-google-play@test-revision";
const accountIdentity = "applications/com.example.spore";

const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-08T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application" as const,
  provider: googlePlayMcpProvider,
  displayName: "Spore Google Play MCP",
  capabilities: [googlePlayListingCollectionCapability],
  secretRef: "SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  grantedScopes: [googlePlayPublisherScope],
  accountIdentity,
  manifestRevision,
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-08T10:00:00Z",
  updatedAt: "2026-09-08T10:00:00Z",
};

const run: Run = {
  id: "22222222-2222-4222-8222-222222222222",
  type: "run",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-08T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "aso-release-manager",
  capability: googlePlayListingCollectionCapability,
  status: "running",
  input: {
    connectionId,
    expectedAccountIdentity: accountIdentity,
    missionId: "44444444-4444-4444-8444-444444444444",
    cycle: 0,
  },
  parentRunId: null,
  roleRevision: null,
  startedAt: "2026-09-08T10:00:00Z",
  completedAt: null,
};

function configuration(packageName: string | null = "com.example.spore") {
  return {
    productSummary: "A microdosing companion.",
    stores: { appleAppId: null, googlePlayPackage: packageName },
  };
}

describe("Google Play listing collection", () => {
  it("persists evidence and the canonical snapshot through one store call", async () => {
    const writes: Array<{
      evidence: Evidence;
      input: StoreListingSnapshotInput;
    }> = [];
    const collect = vi.fn(async () => ({
      content: {
        defaultLocale: "en-US",
        localizations: [
          {
            locale: "en-US",
            name: "Spore",
            subtitle: null,
            shortDescription: "A mindful companion",
            fullDescription: "Description",
            promotionalText: null,
            keywords: [],
            releaseNotes: null,
          },
        ],
        screenshots: [],
        rating: null,
        reviews: [],
      },
      providerResultSha256Input: {
        details: { defaultLanguage: "en-US" },
        listings: [{ language: "en-US", title: "Spore" }],
      },
    }));
    const execute = createGooglePlayListingCollectionHandler({
      connections: { get: async () => connection },
      store: {
        recordCollectedSnapshot: async (
          _applicationId,
          evidence,
          input,
          actorId,
        ) => {
          writes.push({ evidence, input });
          const snapshotData = {
            platform: input.platform,
            externalAppId: input.externalAppId,
            sourceRevision: input.sourceRevision,
            sourceUpdatedAt: input.sourceUpdatedAt,
            collectedAt: input.collectedAt,
            evidenceIds: input.evidenceIds,
            content: input.content,
          };
          return StoreListingSnapshotSchema.parse({
            ...snapshotData,
            id: "66666666-6666-4666-8666-666666666666",
            applicationId,
            version: 1,
            revisionSha256: "a".repeat(64),
            createdBy: actorId,
            createdAt: "2026-09-08T10:01:00Z",
          });
        },
      },
      collect,
      expectedManifestRevision: manifestRevision,
      loadConfiguration: async () => configuration(),
      now: () => new Date("2026-09-08T10:01:00Z"),
    });

    const progress = vi.fn(async () => undefined);
    const output = await execute({
      run,
      progress,
      isCancellationRequested: async () => false,
    });

    expect(output).toMatchObject({
      provider: googlePlayMcpProvider,
      externalAppId: "com.example.spore",
      version: 1,
      localizationCount: 1,
      screenshotsDeferred: true,
    });
    expect(collect).toHaveBeenCalledWith(connection);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.evidence).toMatchObject({
      companyId,
      applicationId,
      source: "google-play-mcp:store-listing",
      causationId: run.id,
      sensitivity: "internal",
    });
    expect(writes[0]?.evidence.content).toMatchObject({
      platform: "google_play",
      externalAppId: "com.example.spore",
      localizationCount: 1,
      screenshotsDeferred: true,
    });
    expect(writes[0]?.input.evidenceIds).toEqual([writes[0]?.evidence.id]);
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "cross application",
      { applicationId: "99999999-9999-4999-8999-999999999999" },
      configuration(),
    ],
    ["unpinned manifest", { manifestRevision: "different" }, configuration()],
    ["wrong provider", { provider: "google-play-console" }, configuration()],
    ["portfolio scope", { scope: "portfolio" as const }, configuration()],
    ["missing capability", { capabilities: [] }, configuration()],
    ["missing OAuth grant", { grantedScopes: [] }, configuration()],
    [
      "wrong account identity",
      { accountIdentity: "applications/com.example.other" },
      configuration(),
    ],
    ["wrong package", {}, configuration("com.example.other")],
    ["disabled", { enabled: false }, configuration()],
  ])("refuses %s before MCP access", async (_name, patch, appConfiguration) => {
    const collect = vi.fn();
    const execute = createGooglePlayListingCollectionHandler({
      connections: { get: async () => ({ ...connection, ...patch }) },
      store: { recordCollectedSnapshot: vi.fn() },
      collect,
      expectedManifestRevision: manifestRevision,
      loadConfiguration: async () => appConfiguration,
    });

    await expect(
      execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(collect).not.toHaveBeenCalled();
  });

  it("refuses a missing connection before MCP access", async () => {
    const collect = vi.fn();
    const execute = createGooglePlayListingCollectionHandler({
      connections: { get: async () => null },
      store: { recordCollectedSnapshot: vi.fn() },
      collect,
      expectedManifestRevision: manifestRevision,
      loadConfiguration: async () => configuration(),
    });

    await expect(
      execute({
        run,
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(collect).not.toHaveBeenCalled();
  });

  it.each([
    [false, true],
    [true, false],
  ])(
    "maps MCP retryable=%s to non-retryable=%s",
    async (retryable, expectedNonRetryable) => {
      const sourceError = new GooglePlayMcpError(
        "provider failed",
        retryable ? "timeout" : "contract",
        retryable,
      );
      const execute = createGooglePlayListingCollectionHandler({
        connections: { get: async () => connection },
        store: { recordCollectedSnapshot: vi.fn() },
        collect: async () => {
          throw sourceError;
        },
        expectedManifestRevision: manifestRevision,
        loadConfiguration: async () => configuration(),
      });

      try {
        await execute({
          run,
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        });
        throw new Error("Expected collection to fail");
      } catch (error) {
        expect(isNonRetryableAgentError(error)).toBe(expectedNonRetryable);
        if (!expectedNonRetryable) expect(error).toBe(sourceError);
      }
    },
  );
});
