import { describe, expect, it, vi } from "vitest";
import type {
  ExternalAction,
  IntegrationConnection,
} from "@lantern/company-model";
import {
  IdempotencyKeySchema,
  ApplicationIdSchema,
  EvidenceIdSchema,
  IntegrationConnectionIdSchema,
  StoreListingProposalIdSchema,
  StoreListingSnapshotIdSchema,
  ApplicationConfigurationSchema,
  googlePlayEditCommitScope,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  type OperatorApplication,
  type StoreListingProposal,
} from "@lantern/contracts";
import { IntegrationConnectionStateError, canonicalSha256 } from "@lantern/db";
import { proposeGooglePlayPublication } from "../src/google-play-publication-proposal.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const companyId = "22222222-2222-4222-8222-222222222222";
const connectionId = IntegrationConnectionIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const proposalId = StoreListingProposalIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);
const packageName = "com.example.spore";

const targetContent: StoreListingProposal["targetContent"] = {
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: null,
      shortDescription: "A private journal",
      fullDescription: "Reflect privately on your routine.",
      promotionalText: null,
      keywords: [],
      releaseNotes: null,
    },
  ],
  screenshots: [],
  rating: null,
  reviews: [],
};

const proposal: StoreListingProposal = {
  id: proposalId,
  applicationId,
  platform: "google_play",
  externalAppId: packageName,
  baseSnapshotId: StoreListingSnapshotIdSchema.parse(
    "55555555-5555-4555-8555-555555555555",
  ),
  baseRevisionSha256: "a".repeat(64),
  targetContent,
  targetContentSha256: canonicalSha256(targetContent),
  diff: [
    {
      type: "CHANGE",
      path: ["localizations", 0, "shortDescription"],
      oldValue: "A journal",
      value: "A private journal",
    },
  ],
  evidenceIds: [EvidenceIdSchema.parse("66666666-6666-4666-8666-666666666666")],
  opportunityIds: [],
  status: "current",
  createdBy: "operator",
  createdAt: "2026-09-09T12:00:00.000Z",
};

const application: OperatorApplication = {
  id: applicationId,
  slug: "spore",
  name: "Spore",
  status: "active",
  defaultMonthlyBudgetMicros: "1000000",
  timezone: "UTC",
  createdAt: "2026-09-09T12:00:00.000Z",
  updatedAt: "2026-09-09T12:00:00.000Z",
  controls: {
    modelActionsEnabled: true,
    externalActionsEnabled: true,
    publishingEnabled: true,
  },
  configuration: ApplicationConfigurationSchema.parse({
    productSummary: "Private journaling companion",
    packageIdentifiers: { iosBundleId: null, androidPackageName: packageName },
    stores: { appleAppId: null, googlePlayPackage: packageName },
  }),
};

const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-09T12:00:00.000Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "77777777-7777-4777-8777-777777777777",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: googlePlayMcpProvider,
  displayName: "Google Play MCP",
  capabilities: [googlePlayListingPublicationCapability],
  secretRef: "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
  grantedScopes: [
    googlePlayPublisherScope,
    googlePlayListingWriteScope,
    googlePlayEditCommitScope,
  ],
  accountIdentity: `applications/${packageName}`,
  manifestRevision: googlePlayMcpAdapterRevision,
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-09T12:00:00.000Z",
  updatedAt: "2026-09-09T12:00:00.000Z",
};

const input = {
  connectionId,
  proposalId,
  requestId: IdempotencyKeySchema.parse("google-play-publication-2026-09-09"),
};

function setup(
  overrides: {
    app?: OperatorApplication;
    connected?: IntegrationConnection | null;
    currentProposal?: StoreListingProposal;
  } = {},
) {
  const applications = {
    list: vi.fn(async () => [overrides.app ?? application]),
    companyId: vi.fn(async () => companyId),
  };
  const connections = {
    get: vi.fn(async () =>
      overrides.connected === undefined ? connection : overrides.connected,
    ),
  };
  const listings = {
    requireCurrentProposal: vi.fn(
      async () => overrides.currentProposal ?? proposal,
    ),
  };
  const actions = {
    propose: vi.fn(async (action: ExternalAction) => action),
  };
  const audit = vi.fn(async () => undefined);
  return {
    dependencies: { applications, connections, listings, actions, audit },
    applications,
    connections,
    listings,
    actions,
    audit,
  };
}

describe("proposeGooglePlayPublication", () => {
  it.each([
    {
      kind: "human" as const,
      id: "payload-user:7",
      source: "payload-dashboard",
      provenanceKind: "human",
    },
    {
      kind: "service" as const,
      id: "growth-mission",
      source: "growth-mission",
      provenanceKind: "tool",
    },
  ])("preserves proposal and attribution for $kind actors", async (actor) => {
    const state = setup();
    const action = await proposeGooglePlayPublication(
      state.dependencies,
      applicationId,
      input,
      actor,
    );

    expect(action).toMatchObject({
      applicationId,
      companyId,
      capability: googlePlayListingPublicationCapability,
      riskClass: 2,
      status: "pending_approval",
      createdBy: { kind: actor.kind, id: actor.id },
      idempotencyKey: `google-play-publication:${connectionId}:${input.requestId}`,
      request: {
        connectionId,
        packageName,
        proposal,
        previewDiff: proposal.diff,
      },
    });
    expect(action.provenance).toEqual([
      expect.objectContaining({
        kind: actor.provenanceKind,
        source: actor.source,
        contentSha256: action.requestSha256,
      }),
    ]);
    expect(state.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "google_play.publication_proposed",
        actor: { kind: actor.kind, id: actor.id },
        applicationId,
        companyId,
      }),
    );
    expect(state.actions.propose).toHaveBeenCalledOnce();
  });

  it("keeps the request digest and idempotency identity stable for retries", async () => {
    const state = setup();
    await proposeGooglePlayPublication(
      state.dependencies,
      applicationId,
      input,
      { kind: "service", id: "growth-mission" },
    );
    await proposeGooglePlayPublication(
      state.dependencies,
      applicationId,
      input,
      { kind: "service", id: "growth-mission" },
    );

    const first = state.actions.propose.mock.calls[0]![0];
    const second = state.actions.propose.mock.calls[1]![0];
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.request).toEqual(first.request);
    expect(second.requestSha256).toBe(first.requestSha256);
  });

  it.each([
    [
      "disabled publishing",
      {
        app: {
          ...application,
          controls: { ...application.controls, publishingEnabled: false },
        },
      },
    ],
    [
      "foreign application connection",
      {
        connected: {
          ...connection,
          applicationId: ApplicationIdSchema.parse(
            "99999999-9999-4999-8999-999999999999",
          ),
        },
      },
    ],
    [
      "invalid connection scope",
      { connected: { ...connection, scope: "portfolio" as const } },
    ],
    [
      "invalid proposal hash",
      { currentProposal: { ...proposal, targetContentSha256: "b".repeat(64) } },
    ],
  ])("refuses %s before action mutation or audit", async (_name, overrides) => {
    const state = setup(overrides);

    await expect(
      proposeGooglePlayPublication(state.dependencies, applicationId, input, {
        kind: "service",
        id: "growth-mission",
      }),
    ).rejects.toBeInstanceOf(IntegrationConnectionStateError);
    expect(state.actions.propose).not.toHaveBeenCalled();
    expect(state.audit).not.toHaveBeenCalled();
  });

  it("refuses a missing connection and a store-rejected proposal without mutation", async () => {
    const missingConnection = setup({ connected: null });
    await expect(
      proposeGooglePlayPublication(
        missingConnection.dependencies,
        applicationId,
        input,
        { kind: "human", id: "payload-user:7" },
      ),
    ).rejects.toThrow("Integration connection not found");

    const rejectedProposal = setup();
    rejectedProposal.listings.requireCurrentProposal.mockRejectedValue(
      new Error("Current store listing proposal not found"),
    );
    await expect(
      proposeGooglePlayPublication(
        rejectedProposal.dependencies,
        applicationId,
        input,
        { kind: "human", id: "payload-user:7" },
      ),
    ).rejects.toThrow("Current store listing proposal not found");

    for (const state of [missingConnection, rejectedProposal]) {
      expect(state.actions.propose).not.toHaveBeenCalled();
      expect(state.audit).not.toHaveBeenCalled();
    }
  });
});
