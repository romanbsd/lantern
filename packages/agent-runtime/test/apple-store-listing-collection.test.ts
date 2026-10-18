import type {
  Evidence,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import {
  AppleStoreListingError,
  StoreScreenshotError,
} from "@lantern/adapters";
import {
  StoreListingSnapshotSchema,
  appleAppMetadataReadScope,
  appleAppStoreConnectProvider,
  appleStoreListingCollectionCapability,
} from "@lantern/contracts";
import type { StoreListingSnapshotInput } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import { createAppleStoreListingCollectionHandler } from "../src/apple-store-listing-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";
const accountIdentity = "apps/123456789";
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
  scope: "application",
  provider: appleAppStoreConnectProvider,
  displayName: "Spore App Store Connect",
  capabilities: [appleStoreListingCollectionCapability],
  secretRef: "SPORE_ASC_API_KEY_JSON",
  grantedScopes: [appleAppMetadataReadScope],
  accountIdentity,
  manifestRevision: "apple-store-listings-v1",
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
  capability: appleStoreListingCollectionCapability,
  status: "running",
  input: {
    connectionId,
    expectedAccountIdentity: accountIdentity,
    platform: "IOS",
  },
  parentRunId: null,
  roleRevision: null,
  startedAt: "2026-09-08T10:00:00Z",
  completedAt: null,
};
const content = {
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: "Grow deliberately",
      shortDescription: null,
      fullDescription: "Mindful tracking",
      promotionalText: null,
      keywords: ["journal"],
      releaseNotes: "Improved reminders",
    },
  ],
  screenshots: [],
  rating: null,
  reviews: [],
} as const;

describe("App Store listing collection", () => {
  it("persists one evidence-linked canonical snapshot", async () => {
    const writes: Array<{
      evidence: Evidence;
      input: StoreListingSnapshotInput;
    }> = [];
    const collect = vi.fn(async () => ({
      content,
      sourceRevision: "info:version:provider-sha",
      providerResultSha256Input: { versionId: "version", title: "Spore" },
    }));
    const execute = createAppleStoreListingCollectionHandler({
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
      loadConfiguration: async () => ({
        productSummary: "A companion",
        stores: { appleAppId: "123456789", googlePlayPackage: null },
      }),
      now: () => new Date("2026-09-08T10:01:00Z"),
    });
    const progress = vi.fn(async () => undefined);

    const output = await execute({
      run,
      progress,
      isCancellationRequested: async () => false,
    });

    expect(output).toMatchObject({
      provider: appleAppStoreConnectProvider,
      applePlatform: "IOS",
      externalAppId: "123456789",
      localizationCount: 1,
      screenshotsDeferred: true,
    });
    expect(collect).toHaveBeenCalledWith(connection, "IOS");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.evidence).toMatchObject({
      companyId,
      applicationId,
      source: "apple-app-store-connect:store-listing",
      causationId: run.id,
    });
    expect(writes[0]?.input.evidenceIds).toEqual([writes[0]?.evidence.id]);
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["wrong provider", { provider: "google-play-console" }],
    ["wrong company", { companyId: "99999999-9999-4999-8999-999999999999" }],
    ["portfolio scope", { scope: "portfolio" }],
    [
      "cross application",
      { applicationId: "99999999-9999-4999-8999-999999999999" },
    ],
    ["disabled", { enabled: false }],
    ["missing capability", { capabilities: [] }],
    ["missing scope", { grantedScopes: [] }],
    ["wrong account", { accountIdentity: "apps/999" }],
  ])("refuses %s before provider access", async (_name, patch) => {
    const collect = vi.fn();
    const execute = createAppleStoreListingCollectionHandler({
      connections: {
        get: async () => ({ ...connection, ...patch }) as IntegrationConnection,
      },
      store: { recordCollectedSnapshot: vi.fn() },
      collect,
      loadConfiguration: async () => ({
        productSummary: "A companion",
        stores: { appleAppId: "123456789", googlePlayPackage: null },
      }),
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

  it("refuses opt-in capture without blob support before provider reads", async () => {
    const collect = vi.fn();
    const recordCollectedSnapshot = vi.fn();
    const execute = createAppleStoreListingCollectionHandler({
      connections: { get: async () => connection },
      store: { recordCollectedSnapshot },
      collect,
      loadConfiguration: async () => ({
        productSummary: "Fixture",
        stores: { appleAppId: "123456789" },
      }),
    });
    await expect(
      execute({
        run: {
          ...run,
          input: { ...(run.input as object), includeScreenshots: true },
        },
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(collect).not.toHaveBeenCalled();
    expect(recordCollectedSnapshot).not.toHaveBeenCalled();
  });

  it("does not record a snapshot after screenshot materialization fails", async () => {
    const collect = vi.fn(async () => ({
      content,
      sourceRevision: "fixture",
      providerResultSha256Input: {},
    }));
    const recordCollectedSnapshot = vi.fn(),
      warn = vi.fn();
    const captureScreenshots = vi.fn(async () => {
      throw new StoreScreenshotError("invalid screenshot");
    });
    const execute = createAppleStoreListingCollectionHandler({
      connections: { get: async () => connection },
      store: { recordCollectedSnapshot },
      collect,
      captureScreenshots,
      logger: { warn } as never,
      loadConfiguration: async () => ({
        productSummary: "Fixture",
        stores: { appleAppId: "123456789" },
      }),
    });
    await expect(
      execute({
        run: {
          ...run,
          input: { ...(run.input as object), includeScreenshots: true },
        },
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(collect).toHaveBeenCalledWith(connection, "IOS", true);
    expect(recordCollectedSnapshot).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "apple_store_listing.collection_failed",
        applicationId,
        runId: run.id,
        errorCode: "apple_store_listing.screenshot_capture_failed",
      }),
      expect.any(String),
    );
  });

  it.each([
    [false, true],
    [true, false],
  ])(
    "maps provider retryable=%s to non-retryable=%s",
    async (retryable, expectedNonRetryable) => {
      const sourceError = new AppleStoreListingError(
        "provider failed",
        "outage",
        retryable,
      );
      const execute = createAppleStoreListingCollectionHandler({
        connections: { get: async () => connection },
        store: { recordCollectedSnapshot: vi.fn() },
        collect: async () => {
          throw sourceError;
        },
        loadConfiguration: async () => ({
          productSummary: "A companion",
          stores: { appleAppId: "123456789", googlePlayPackage: null },
        }),
      });
      try {
        await execute({
          run,
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        });
        throw new Error("Expected collection failure");
      } catch (error) {
        expect(isNonRetryableAgentError(error)).toBe(expectedNonRetryable);
      }
    },
  );
});
