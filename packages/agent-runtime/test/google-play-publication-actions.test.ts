import type { StoreListingStore } from "@lantern/db";
import { GooglePlayMcpError } from "@lantern/adapters";
import type {
  ExternalAction,
  IntegrationConnection,
  JsonValue,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  StoreListingProposalIdSchema,
  StoreListingSnapshotIdSchema,
  ApplicationConfigurationSchema,
  GooglePlayPublicationActionRequestSchema,
  StoreListingSnapshotSchema,
  googlePlayEditCommitScope,
  googlePlayListingCollectionCapability,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  type GooglePlayPublicationResult,
  type StoreListingProposal,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";
import {
  StoreListingNotFoundError,
  StoreListingConflictError,
} from "@lantern/db";
import { storeListingRevisionSha256 } from "@lantern/core";
import { SecretResolutionError } from "@lantern/config";
import { describe, expect, it, vi } from "vitest";
import { ExternalActionExecutionError } from "../src/external-action-runtime.js";
import { createGooglePlayPublicationActionAdapter } from "../src/google-play-publication-actions.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const companyId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const proposalId = StoreListingProposalIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);
const packageName = "com.example.spore";

const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "Private microdosing companion",
  packageIdentifiers: {
    iosBundleId: null,
    androidPackageName: packageName,
  },
  stores: { appleAppId: null, googlePlayPackage: packageName },
});

const targetContent: StoreListingProposal["targetContent"] = {
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: null,
      shortDescription: "A private microdosing journal",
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

const baseInput = {
  platform: "google_play" as const,
  externalAppId: packageName,
  sourceRevision: "fixture-base",
  content: {
    ...targetContent,
    localizations: [
      { ...targetContent.localizations[0]!, shortDescription: "A journal" },
    ],
  },
};
const baseSnapshot = StoreListingSnapshotSchema.parse({
  ...baseInput,
  id: "55555555-5555-4555-8555-555555555555",
  applicationId,
  revisionSha256: storeListingRevisionSha256(baseInput),
  version: 1,
  sourceUpdatedAt: null,
  collectedAt: "2026-09-09T12:00:00Z",
  evidenceIds: ["66666666-6666-4666-8666-666666666666"],
  createdBy: "fixture",
  createdAt: "2026-09-09T12:00:00Z",
});
const proposal: StoreListingProposal = {
  id: proposalId,
  applicationId,
  platform: "google_play",
  externalAppId: packageName,
  baseSnapshotId: StoreListingSnapshotIdSchema.parse(
    "55555555-5555-4555-8555-555555555555",
  ),
  baseRevisionSha256: baseSnapshot.revisionSha256,
  targetContent,
  targetContentSha256: canonicalSha256(targetContent),
  diff: [
    {
      type: "CHANGE",
      path: ["localizations", 0, "shortDescription"],
      oldValue: "A journal",
      value: "A private microdosing journal",
    },
  ],
  evidenceIds: [EvidenceIdSchema.parse("66666666-6666-4666-8666-666666666666")],
  opportunityIds: [],
  status: "current",
  createdBy: "operator",
  createdAt: "2026-09-09T12:00:00Z",
};

const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-09T12:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "77777777-7777-4777-8777-777777777777",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: googlePlayMcpProvider,
  displayName: "Google Play MCP",
  capabilities: [
    googlePlayListingCollectionCapability,
    googlePlayListingPublicationCapability,
  ],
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
  lastCheckedAt: "2026-09-09T12:00:00Z",
  updatedAt: "2026-09-09T12:00:00Z",
};

const publication: GooglePlayPublicationResult = {
  provider: googlePlayMcpProvider,
  observedAt: "2026-09-09T12:05:00Z",
  kind: "metadata_publication",
  proposalId,
  proposalContentSha256: proposal.targetContentSha256,
  packageName,
  editId: "edit-1",
  committed: true,
  operations: [
    {
      locale: "en-US",
      operation: "updated",
      changedFields: ["shortDescription"],
    },
  ],
  resultingListings: [
    {
      language: "en-US",
      title: "Spore",
      shortDescription: "A private microdosing journal",
      fullDescription: "Reflect privately on your routine.",
      video: null,
    },
  ],
};

function buildAction(overrides: Partial<ExternalAction> = {}): ExternalAction {
  const request = GooglePlayPublicationActionRequestSchema.parse({
    connectionId,
    packageName,
    proposal,
    previewDiff: proposal.diff,
  });
  return {
    id: "88888888-8888-4888-8888-888888888888",
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-09T12:01:00Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: "99999999-9999-4999-8999-999999999999",
    causationId: proposalId,
    correlationId: proposalId,
    provenance: [],
    runId: null,
    capability: googlePlayListingPublicationCapability,
    riskClass: 2,
    status: "executing",
    request: request as JsonValue,
    requestSha256: canonicalSha256(request),
    idempotencyKey: "google-play-publication-request-1",
    approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    providerReference: null,
    ...overrides,
  };
}

function harness(
  overrides: {
    action?: ExternalAction;
    currentProposal?: StoreListingProposal;
    baseSnapshot?: StoreListingSnapshot;
    missingBase?: boolean;
    connection?: IntegrationConnection | null;
    publishingEnabled?: boolean;
    applicationConfiguration?: typeof configuration;
    application?: null;
    publish?: () => Promise<GooglePlayPublicationResult>;
    snapshotError?: Error;
    loadSecret?: () => string;
    useDefaultNow?: boolean;
  } = {},
) {
  const recorded: Array<{ evidence: unknown; input: unknown }> = [];
  const snapshot: StoreListingSnapshot = {
    ownedReviewRatingObservation: null,
    id: StoreListingSnapshotIdSchema.parse(
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ),
    applicationId,
    platform: "google_play",
    externalAppId: packageName,
    sourceRevision: `${googlePlayMcpAdapterRevision}:digest`,
    sourceUpdatedAt: null,
    collectedAt: publication.observedAt,
    evidenceIds: [
      EvidenceIdSchema.parse("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
    ],
    content: proposal.targetContent,
    version: 2,
    revisionSha256: "d".repeat(64),
    createdBy: "google-play-publication",
    createdAt: publication.observedAt,
  };
  const dependencies = {
    connections: {
      get: vi.fn(async () =>
        overrides.connection === undefined ? connection : overrides.connection,
      ),
    },
    listings: {
      requireSnapshot: vi.fn(async () => {
        if (overrides.missingBase)
          throw new StoreListingNotFoundError("Missing fixture base");
        return overrides.baseSnapshot ?? baseSnapshot;
      }),
      requireCurrentProposal: vi.fn(
        async () => overrides.currentProposal ?? proposal,
      ),
      recordCollectedSnapshot: vi.fn(
        async (
          _applicationId: string,
          evidence: unknown,
          input: Parameters<StoreListingStore["recordCollectedSnapshot"]>[2],
        ) => {
          recorded.push({ evidence, input });
          if (overrides.snapshotError) throw overrides.snapshotError;
          return {
            ...snapshot,
            evidenceIds: input.evidenceIds,
            content: input.content,
          };
        },
      ),
    },
    loadApplication: vi.fn(async () =>
      overrides.application === null
        ? null
        : {
            companyId,
            status: "active",
            controls: {
              externalActionsEnabled: true,
              modelActionsEnabled: true,
              publishingEnabled: overrides.publishingEnabled ?? true,
            },
            configuration: overrides.applicationConfiguration ?? configuration,
          },
    ),
    loadSecret: vi.fn(overrides.loadSecret ?? (() => "service-account-json")),
    publish: vi.fn(overrides.publish ?? (async () => publication)),
    ...(overrides.useDefaultNow
      ? {}
      : { now: () => new Date("2026-09-09T12:05:01Z") }),
  };
  return {
    action: overrides.action ?? buildAction(),
    adapter: createGooglePlayPublicationActionAdapter(dependencies),
    dependencies,
    recorded,
  };
}

describe("Google Play publication external action", () => {
  it("refuses evidence readiness failures before credentials or publication", async () => {
    const test = harness();
    const refusal = new StoreListingConflictError(
      "Store listing evidence must remain current and eligible for model use",
    );
    test.dependencies.listings.requireCurrentProposal.mockRejectedValueOnce(
      refusal,
    );
    await expect(
      test.adapter.execute({
        action: test.action,
        idempotencyKey: test.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(refusal);
    expect(test.dependencies.loadSecret).not.toHaveBeenCalled();
    expect(test.dependencies.publish).not.toHaveBeenCalled();
    expect(test.recorded).toEqual([]);
  });

  it.each(["missing", "foreign", "wrong-id", "corrupt-digest"])(
    "refuses a %s immutable base before credentials or publication",
    async (kind) => {
      let base = baseSnapshot;
      if (kind === "foreign")
        base = StoreListingSnapshotSchema.parse({
          ...base,
          applicationId: "10101010-1010-4010-8010-101010101010",
        });
      if (kind === "wrong-id")
        base = StoreListingSnapshotSchema.parse({
          ...base,
          id: "10101010-1010-4010-8010-101010101010",
        });
      if (kind === "corrupt-digest")
        base = { ...base, revisionSha256: "f".repeat(64) };
      const test = harness({
        baseSnapshot: base,
        missingBase: kind === "missing",
      });
      await expect(
        test.adapter.execute({
          action: test.action,
          idempotencyKey: test.action.idempotencyKey,
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({
        code: "invalid_publication_base",
        retryable: false,
      });
      expect(test.dependencies.loadSecret).not.toHaveBeenCalled();
      expect(test.dependencies.publish).not.toHaveBeenCalled();
      expect(test.recorded).toHaveLength(0);
    },
  );

  it("does not hide unexpected base-store failures as policy refusals", async () => {
    const test = harness();
    const error = new Error("Fixture database unavailable");
    test.dependencies.listings.requireSnapshot.mockRejectedValueOnce(error);
    await expect(
      test.adapter.execute({
        action: test.action,
        idempotencyKey: test.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(error);
    expect(test.dependencies.publish).not.toHaveBeenCalled();
  });
  it("rehydrates approved state and persists readback evidence plus snapshot", async () => {
    const test = harness();
    await expect(
      test.adapter.execute({
        action: test.action,
        idempotencyKey: test.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      providerReference: `${packageName}:${proposalId}`,
      response: {
        publication: { kind: "metadata_publication", committed: true },
        snapshotId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        resultingRevisionSha256: "d".repeat(64),
      },
    });
    expect(test.dependencies.publish).toHaveBeenCalledExactlyOnceWith({
      proposal,
      baseSnapshot,
      packageName,
      secretJson: "service-account-json",
    });
    expect(
      test.dependencies.listings.requireSnapshot,
    ).toHaveBeenCalledExactlyOnceWith(applicationId, proposal.baseSnapshotId);
    expect(test.recorded).toHaveLength(1);
    expect(test.recorded[0]).toMatchObject({
      evidence: {
        applicationId,
        source: "aso:google_play:metadata_publication",
        causationId: test.action.id,
      },
      input: {
        platform: "google_play",
        externalAppId: packageName,
        content: targetContent,
      },
    });

    const defaults = harness({
      action: buildAction({ correlationId: null }),
      useDefaultNow: true,
    });
    await expect(
      defaults.adapter.execute({
        action: defaults.action,
        idempotencyKey: defaults.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      providerReference: `${packageName}:${proposalId}`,
    });
    expect(defaults.recorded[0]).toMatchObject({
      evidence: { correlationId: defaults.action.id },
    });
  });

  it("marks post-commit readback persistence failure unknown and never republishes", async () => {
    const test = harness({ snapshotError: new Error("database write failed") });
    await expect(
      test.adapter.execute({
        action: test.action,
        idempotencyKey: test.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ExternalActionExecutionError &&
        error.outcomeUnknown &&
        !error.retryable,
    );
    expect(test.dependencies.publish).toHaveBeenCalledTimes(1);
    expect(
      test.dependencies.listings.recordCollectedSnapshot,
    ).toHaveBeenCalledTimes(1);
  });

  it("keeps a no-change readback persistence failure known and non-retryable", async () => {
    const test = harness({
      snapshotError: new Error("database write failed"),
      publish: async () => ({ ...publication, committed: false }),
    });
    await expect(
      test.adapter.execute({
        action: test.action,
        idempotencyKey: test.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ExternalActionExecutionError &&
        !error.outcomeUnknown &&
        !error.retryable,
    );
    expect(test.dependencies.publish).toHaveBeenCalledTimes(1);
    expect(
      test.dependencies.listings.recordCollectedSnapshot,
    ).toHaveBeenCalledTimes(1);
  });

  it("refuses tampering, stale proposals, disabled publishing, and missing grants", async () => {
    const tampered = harness({
      action: buildAction({ requestSha256: "f".repeat(64) }),
    });
    await expect(
      tampered.adapter.execute({
        action: tampered.action,
        idempotencyKey: tampered.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "invalid_publication_request" });
    expect(tampered.dependencies.publish).not.toHaveBeenCalled();

    const originalRequest = GooglePlayPublicationActionRequestSchema.parse(
      buildAction().request,
    );
    const scopedRequest = {
      ...originalRequest,
      proposal: {
        ...originalRequest.proposal,
        applicationId: "10101010-1010-4010-8010-101010101010",
      },
    };
    const wrongScope = harness({
      action: buildAction({
        request: scopedRequest as JsonValue,
        requestSha256: canonicalSha256(scopedRequest),
      }),
    });
    await expect(
      wrongScope.adapter.execute({
        action: wrongScope.action,
        idempotencyKey: wrongScope.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_scope_mismatch" });

    const malformed = harness({
      action: buildAction({ request: {} }),
    });
    await expect(
      malformed.adapter.execute({
        action: malformed.action,
        idempotencyKey: malformed.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "invalid_publication_request" });

    const stale = harness({
      currentProposal: { ...proposal, targetContentSha256: "e".repeat(64) },
    });
    await expect(
      stale.adapter.execute({
        action: stale.action,
        idempotencyKey: stale.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "stale_listing_proposal" });

    const disabled = harness({ publishingEnabled: false });
    await expect(
      disabled.adapter.execute({
        action: disabled.action,
        idempotencyKey: disabled.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_disabled" });

    const missingApplication = harness({ application: null });
    await expect(
      missingApplication.adapter.execute({
        action: missingApplication.action,
        idempotencyKey: missingApplication.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_disabled" });

    const packageDrift = harness({
      applicationConfiguration: ApplicationConfigurationSchema.parse({
        ...configuration,
        stores: {
          ...configuration.stores,
          googlePlayPackage: "com.example.other",
        },
      }),
    });
    await expect(
      packageDrift.adapter.execute({
        action: packageDrift.action,
        idempotencyKey: packageDrift.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_disabled" });

    const unauthorized = harness({
      connection: { ...connection, grantedScopes: [googlePlayPublisherScope] },
    });
    await expect(
      unauthorized.adapter.execute({
        action: unauthorized.action,
        idempotencyKey: unauthorized.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_connection_unauthorized" });

    const missingConnection = harness({ connection: null });
    await expect(
      missingConnection.adapter.execute({
        action: missingConnection.action,
        idempotencyKey: missingConnection.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_connection_unauthorized" });

    const invalidIdentity = harness({
      connection: { ...connection, accountIdentity: "packages/spore" },
    });
    await expect(
      invalidIdentity.adapter.execute({
        action: invalidIdentity.action,
        idempotencyKey: invalidIdentity.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_connection_unauthorized" });
  });

  it("classifies unavailable credentials without hiding unexpected failures", async () => {
    const unavailable = harness({
      loadSecret: () => {
        throw new SecretResolutionError(
          "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON",
          "missing",
          "missing",
        );
      },
    });
    await expect(
      unavailable.adapter.execute({
        action: unavailable.action,
        idempotencyKey: unavailable.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "credential_unavailable" });

    const unexpected = new Error("secret backend failed");
    const failed = harness({
      loadSecret: () => {
        throw unexpected;
      },
    });
    await expect(
      failed.adapter.execute({
        action: failed.action,
        idempotencyKey: failed.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(unexpected);
  });

  it("retries provider outages but reconciles ambiguous commits", async () => {
    const outage = harness({
      publish: async () => {
        throw new GooglePlayMcpError("offline", "unavailable", true);
      },
    });
    await expect(
      outage.adapter.execute({
        action: outage.action,
        idempotencyKey: outage.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ retryable: true, outcomeUnknown: false });

    const unexpected = new Error("unexpected provider wrapper failure");
    const broken = harness({
      publish: async () => {
        throw unexpected;
      },
    });
    await expect(
      broken.adapter.execute({
        action: broken.action,
        idempotencyKey: broken.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(unexpected);

    const ambiguous = harness({
      publish: async () => {
        throw new GooglePlayMcpError(
          "commit outcome unknown",
          "reconciliation_required",
          false,
        );
      },
    });
    await expect(
      ambiguous.adapter.execute({
        action: ambiguous.action,
        idempotencyKey: ambiguous.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ExternalActionExecutionError &&
        error.outcomeUnknown &&
        !error.retryable,
    );
  });
});
