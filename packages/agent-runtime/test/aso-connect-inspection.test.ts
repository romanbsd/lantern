import type {
  Evidence,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  StoreListingProposalIdSchema,
  StoreListingSnapshotIdSchema,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectCapability,
  asoConnectMetadataReadScope,
  asoConnectProvider,
  asoConnectValidationScope,
  type StoreListingProposal,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import { AsoConnectError } from "@lantern/adapters";
import { createAsoConnectInspectionHandler } from "../src/aso-connect-inspection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const companyId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const proposalId = StoreListingProposalIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);
const bundleId = "com.example.spore";
const appleAppId = "123456789";

const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-09T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "55555555-5555-4555-8555-555555555555",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: asoConnectProvider as typeof asoConnectProvider,
  displayName: "Spore ASO Connect",
  capabilities: [asoConnectCapability],
  secretRef: "LANTERN_APP_STORE_CONNECT_API_KEY_JSON",
  grantedScopes: [asoConnectValidationScope, asoConnectMetadataReadScope],
  accountIdentity: asoConnectAccountIdentity(bundleId),
  manifestRevision: asoConnectAdapterRevision,
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-09T10:00:00Z",
  updatedAt: "2026-09-09T10:00:00Z",
};

const proposal: StoreListingProposal = {
  id: proposalId,
  applicationId,
  platform: "apple_app_store",
  externalAppId: appleAppId,
  baseSnapshotId: StoreListingSnapshotIdSchema.parse(
    "66666666-6666-4666-8666-666666666666",
  ),
  baseRevisionSha256: "a".repeat(64),
  targetContent: {
    defaultLocale: "en-US",
    localizations: [
      {
        locale: "en-US",
        name: "Spore",
        subtitle: "Mindful microdosing",
        shortDescription: null,
        fullDescription: "Description",
        promotionalText: null,
        keywords: ["microdose"],
        releaseNotes: null,
      },
    ],
    screenshots: [],
    rating: null,
    reviews: [],
  },
  targetContentSha256: "b".repeat(64),
  diff: [
    {
      type: "CHANGE",
      path: ["localizations", 0, "subtitle"],
      oldValue: null,
      value: "Mindful microdosing",
    },
  ],
  evidenceIds: [EvidenceIdSchema.parse("77777777-7777-4777-8777-777777777777")],
  opportunityIds: [],
  status: "current",
  createdBy: "operator",
  createdAt: "2026-09-09T10:00:00Z",
};

function run(operation: Record<string, Run["input"]>): Run {
  return {
    id: "88888888-8888-4888-8888-888888888888",
    type: "run",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-09T10:00:00Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "55555555-5555-4555-8555-555555555555",
    causationId: null,
    correlationId: null,
    provenance: [],
    role: "aso-release-manager",
    capability: asoConnectCapability,
    status: "running",
    input: {
      connectionId,
      idempotencyKey: "aso-connect-inspection-1234",
      freshnessDays: 30,
      operation,
    },
    parentRunId: null,
    roleRevision: null,
    startedAt: "2026-09-09T10:00:00Z",
    completedAt: null,
  };
}

const configuration = {
  productSummary: "A private companion",
  packageIdentifiers: { iosBundleId: bundleId, androidPackageName: null },
  stores: { appleAppId, googlePlayPackage: null },
};

describe("ASO Connect inspection", () => {
  it("loads only a current scoped proposal and persists immutable validation evidence", async () => {
    const recorded: Evidence[] = [];
    const inspect = vi.fn(async () => ({
      provider: asoConnectProvider as typeof asoConnectProvider,
      adapterRevision:
        asoConnectAdapterRevision as typeof asoConnectAdapterRevision,
      observedAt: "2026-09-09T10:05:00Z",
      kind: "metadata_validation" as const,
      proposalId,
      proposalContentSha256: proposal.targetContentSha256,
      valid: true,
      localizations: [
        {
          locale: "en-US",
          valid: true,
          errors: [],
          warnings: [],
          characterCounts: {
            title: 5,
            subtitle: 19,
            keywords: 9,
            keywordsRemaining: 91,
          },
          keywordCount: 1,
        },
      ],
    }));
    const handler = createAsoConnectInspectionHandler({
      connections: { get: async () => connection },
      listings: { requireCurrentProposal: async () => proposal },
      evidence: {
        record: async (item) => {
          recorded.push(item);
          return item;
        },
      },
      loadConfiguration: async () => configuration,
      inspect,
      now: () => new Date("2026-09-09T10:05:01Z"),
    });
    const progress = vi.fn(async () => undefined);

    await expect(
      handler({
        run: run({ kind: "validate_proposal", proposalId }),
        progress,
        isCancellationRequested: async () => false,
      }),
    ).resolves.toMatchObject({
      proposalId,
      valid: true,
      resultKind: "metadata_validation",
    });
    expect(inspect).toHaveBeenCalledExactlyOnceWith({
      connection,
      bundleId,
      proposal,
    });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      companyId,
      applicationId,
      source: "aso:aso_connect:metadata_validation",
      sensitivity: "internal",
      expiresAt: null,
      causationId: "88888888-8888-4888-8888-888888888888",
    });
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it("refuses a stale proposal before ASO Connect is invoked", async () => {
    const inspect = vi.fn();
    const handler = createAsoConnectInspectionHandler({
      connections: { get: async () => connection },
      listings: {
        requireCurrentProposal: async () => {
          throw new Error("Store listing proposal is stale");
        },
      },
      evidence: { record: vi.fn() },
      loadConfiguration: async () => configuration,
      inspect,
    });
    await expect(
      handler({
        run: run({ kind: "validate_proposal", proposalId }),
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toThrow("stale");
    expect(inspect).not.toHaveBeenCalled();
  });

  it.each([
    [
      "missing connection",
      null,
      configuration,
      "Integration connection not found",
    ],
    [
      "invalid configuration",
      connection,
      { productSummary: "missing identifiers", unexpected: true },
      "configuration",
    ],
    [
      "missing bundle",
      connection,
      { productSummary: "missing bundle" },
      "bundle ID",
    ],
  ])(
    "refuses %s before provider access",
    async (_name, scopedConnection, scopedConfiguration, message) => {
      const inspect = vi.fn();
      const handler = createAsoConnectInspectionHandler({
        connections: { get: async () => scopedConnection },
        listings: { requireCurrentProposal: async () => proposal },
        evidence: { record: vi.fn() },
        loadConfiguration: async () => scopedConfiguration,
        inspect,
      });
      await expect(
        handler({
          run: run({ kind: "validate_proposal", proposalId }),
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        }),
      ).rejects.toThrow(message);
      expect(inspect).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["wrong platform", { platform: "google_play" as const }],
    ["wrong app", { externalAppId: "987654321" }],
  ])(
    "refuses a %s proposal after current-revision hydration",
    async (_name, patch) => {
      const inspect = vi.fn();
      const handler = createAsoConnectInspectionHandler({
        connections: { get: async () => connection },
        listings: {
          requireCurrentProposal: async () => ({ ...proposal, ...patch }),
        },
        evidence: { record: vi.fn() },
        loadConfiguration: async () => configuration,
        inspect,
      });
      await expect(
        handler({
          run: run({ kind: "validate_proposal", proposalId }),
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        }),
      ).rejects.toSatisfy(isNonRetryableAgentError);
      expect(inspect).not.toHaveBeenCalled();
    },
  );

  it("maps non-retryable adapter failures and preserves retryable outages", async () => {
    const execute = (error: AsoConnectError) =>
      createAsoConnectInspectionHandler({
        connections: { get: async () => connection },
        listings: { requireCurrentProposal: async () => proposal },
        evidence: { record: vi.fn() },
        loadConfiguration: async () => configuration,
        inspect: async () => {
          throw error;
        },
      })({
        run: run({ kind: "validate_proposal", proposalId }),
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      });

    await expect(
      execute(new AsoConnectError("bad contract", "contract", false)),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    const outage = new AsoConnectError("temporary outage", "unavailable", true);
    await expect(execute(outage)).rejects.toBe(outage);
  });

  it.each([
    ["wrong provider", { provider: "app-market-mcp" }],
    ["portfolio scope", { scope: "portfolio" }],
    [
      "cross application",
      { applicationId: "99999999-9999-4999-8999-999999999999" },
    ],
    ["cross company", { companyId: "99999999-9999-4999-8999-999999999999" }],
    ["disabled", { enabled: false }],
    [
      "unhealthy",
      {
        health: {
          status: "failing",
          code: "failed",
          message: "failed",
          retryAt: null,
        },
      },
    ],
    ["wrong account", { accountIdentity: "bundleIds/com.example.other" }],
    ["unpinned revision", { manifestRevision: "main" }],
    ["missing capability", { capabilities: [] }],
    [
      "missing validation scope",
      { grantedScopes: [asoConnectMetadataReadScope] },
    ],
  ])("refuses %s before provider access", async (_name, patch) => {
    const inspect = vi.fn();
    const handler = createAsoConnectInspectionHandler({
      connections: {
        get: async () => ({ ...connection, ...patch }) as IntegrationConnection,
      },
      listings: { requireCurrentProposal: async () => proposal },
      evidence: { record: vi.fn() },
      loadConfiguration: async () => configuration,
      inspect,
    });
    await expect(
      handler({
        run: run({ kind: "validate_proposal", proposalId }),
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(inspect).not.toHaveBeenCalled();
  });

  it("requires a separate read grant and credential for current metadata", async () => {
    const inspect = vi.fn();
    const handler = createAsoConnectInspectionHandler({
      connections: { get: async () => ({ ...connection, secretRef: null }) },
      listings: { requireCurrentProposal: vi.fn() },
      evidence: { record: vi.fn() },
      loadConfiguration: async () => configuration,
      inspect,
    });
    await expect(
      handler({
        run: run({ kind: "current_metadata", locale: "en-US" }),
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(inspect).not.toHaveBeenCalled();
  });

  it("requires the configured Apple store ID before validating a proposal", async () => {
    const inspect = vi.fn();
    const handler = createAsoConnectInspectionHandler({
      connections: { get: async () => connection },
      listings: { requireCurrentProposal: async () => proposal },
      evidence: { record: vi.fn() },
      loadConfiguration: async () => ({
        ...configuration,
        stores: { appleAppId: null, googlePlayPackage: null },
      }),
      inspect,
    });
    await expect(
      handler({
        run: run({ kind: "validate_proposal", proposalId }),
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(inspect).not.toHaveBeenCalled();
  });

  it("records an expiring normalized current-metadata source claim without loading proposals", async () => {
    const recorded: Evidence[] = [];
    const listings = { requireCurrentProposal: vi.fn() };
    const handler = createAsoConnectInspectionHandler({
      connections: { get: async () => connection },
      listings,
      evidence: {
        record: async (item) => {
          recorded.push(item);
          return item;
        },
      },
      loadConfiguration: async () => configuration,
      inspect: async ({ bundleId: actualBundleId, locale }) => ({
        provider: asoConnectProvider as typeof asoConnectProvider,
        adapterRevision:
          asoConnectAdapterRevision as typeof asoConnectAdapterRevision,
        observedAt: "2026-09-09T10:05:00Z",
        kind: "current_metadata",
        bundleId: actualBundleId,
        requestedLocale: locale ?? "",
        primaryLocale: "en-US",
        localeStatus: {
          versionLocaleExists: true,
          editableLocaleExists: false,
          appInfoLocaleExists: true,
          existingVersionLocales: ["en-US"],
          existingEditableLocales: [],
          existingAppInfoLocales: ["en-US"],
        },
        current: {
          name: "Spore",
          subtitle: "Mindful microdosing",
          keywords: ["microdose"],
          description: "Description",
          releaseNotes: null,
          promotionalText: null,
          supportUrl: null,
          marketingUrl: null,
        },
        editable: null,
      }),
    });
    await expect(
      handler({
        run: run({ kind: "current_metadata", locale: "en-US" }),
        progress: async () => undefined,
        isCancellationRequested: async () => false,
      }),
    ).resolves.toMatchObject({ bundleId, locale: "en-US", exactLocale: true });
    expect(listings.requireCurrentProposal).not.toHaveBeenCalled();
    expect(recorded[0]).toMatchObject({
      source: "aso:aso_connect:current_metadata",
      expiresAt: "2026-10-09T10:05:00.000Z",
    });
  });
});
