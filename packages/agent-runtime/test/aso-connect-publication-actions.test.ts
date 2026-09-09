import type {
  ExternalAction,
  IntegrationConnection,
  JsonValue,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  AsoConnectPublicationActionRequestSchema,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectCapability,
  asoConnectMetadataReadScope,
  asoConnectMetadataWriteScope,
  asoConnectPublicationCapability,
  asoConnectProvider,
  asoConnectValidationScope,
  type AsoConnectPublicationResult,
  type StoreListingProposal,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import { AsoConnectError } from "@lantern/adapters";
import { canonicalSha256 } from "@lantern/db";
import { describe, expect, it, vi } from "vitest";
import { createAsoConnectPublicationActionAdapter } from "../src/aso-connect-publication-actions.js";
import { ExternalActionExecutionError } from "../src/external-action-runtime.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const proposalId = "44444444-4444-4444-8444-444444444444";
const bundleId = "com.example.spore";
const appleAppId = "123456789";

const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "Private microdosing companion",
  packageIdentifiers: { iosBundleId: bundleId, androidPackageName: null },
  stores: { appleAppId, googlePlayPackage: null },
});

const targetContent: StoreListingProposal["targetContent"] = {
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: "Mindful microdosing",
      shortDescription: null,
      fullDescription: "Private reflection.",
      promotionalText: null,
      keywords: ["microdose", "journal"],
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
  platform: "apple_app_store",
  externalAppId: appleAppId,
  baseSnapshotId: "55555555-5555-4555-8555-555555555555",
  baseRevisionSha256: "a".repeat(64),
  targetContent,
  targetContentSha256: canonicalSha256(targetContent),
  diff: [
    {
      type: "CHANGE",
      path: ["localizations", 0, "subtitle"],
      oldValue: "Journal",
      value: "Mindful microdosing",
    },
  ],
  evidenceIds: ["66666666-6666-4666-8666-666666666666"],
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
  provider: asoConnectProvider,
  displayName: "ASO Connect",
  capabilities: [asoConnectCapability, asoConnectPublicationCapability],
  secretRef: "ASC_SECRET",
  grantedScopes: [
    asoConnectValidationScope,
    asoConnectMetadataReadScope,
    asoConnectMetadataWriteScope,
  ],
  accountIdentity: asoConnectAccountIdentity(bundleId),
  manifestRevision: asoConnectAdapterRevision,
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-09T12:00:00Z",
  updatedAt: "2026-09-09T12:00:00Z",
};

const publication: AsoConnectPublicationResult = {
  provider: asoConnectProvider,
  adapterRevision: asoConnectAdapterRevision,
  observedAt: "2026-09-09T12:05:00Z",
  kind: "metadata_publication",
  proposalId,
  proposalContentSha256: proposal.targetContentSha256,
  bundleId,
  operations: [
    {
      locale: "en-US",
      target: "app_info",
      operation: "updated",
      changedFields: ["subtitle"],
    },
    {
      locale: "en-US",
      target: "version",
      operation: "unchanged",
      changedFields: [],
    },
  ],
  resultingMetadata: [
    {
      provider: asoConnectProvider,
      adapterRevision: asoConnectAdapterRevision,
      observedAt: "2026-09-09T12:05:00Z",
      kind: "current_metadata",
      bundleId,
      requestedLocale: "en-US",
      primaryLocale: "en-US",
      localeStatus: {
        versionLocaleExists: true,
        editableLocaleExists: true,
        appInfoLocaleExists: true,
        existingVersionLocales: ["en-US"],
        existingEditableLocales: ["en-US"],
        existingAppInfoLocales: ["en-US"],
      },
      current: {
        name: "Spore",
        subtitle: "Mindful microdosing",
        keywords: ["microdose", "journal"],
        description: "Private reflection.",
        releaseNotes: null,
        promotionalText: null,
        supportUrl: null,
        marketingUrl: null,
      },
      editable: {
        keywords: ["microdose", "journal"],
        description: "Private reflection.",
        releaseNotes: null,
        promotionalText: null,
        supportUrl: null,
        marketingUrl: null,
      },
    },
  ],
};

function buildAction(overrides: Partial<ExternalAction> = {}): ExternalAction {
  const request = AsoConnectPublicationActionRequestSchema.parse({
    connectionId,
    bundleId,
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
    capability: asoConnectPublicationCapability,
    riskClass: 2,
    status: "executing",
    request: request as JsonValue,
    requestSha256: canonicalSha256(request),
    idempotencyKey: "aso-publication-request-1",
    approvalId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    providerReference: null,
    ...overrides,
  };
}

function harness(
  overrides: {
    action?: ExternalAction;
    currentProposal?: StoreListingProposal;
    application?: null | {
      companyId: string;
      status: string;
      controls: {
        externalActionsEnabled: boolean;
        modelActionsEnabled: boolean;
        publishingEnabled: boolean;
      };
      configuration: typeof configuration;
    };
    connection?: IntegrationConnection | null;
    publish?: () => Promise<AsoConnectPublicationResult>;
    loadSecret?: () => string;
  } = {},
) {
  const recorded: Array<{ evidence: unknown; input: unknown }> = [];
  const snapshot: StoreListingSnapshot = {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    applicationId,
    platform: "apple_app_store",
    externalAppId: appleAppId,
    sourceRevision: `${asoConnectAdapterRevision}:digest`,
    sourceUpdatedAt: null,
    collectedAt: publication.observedAt,
    evidenceIds: ["cccccccc-cccc-4ccc-8ccc-cccccccccccc"],
    content: proposal.targetContent,
    version: 2,
    revisionSha256: "d".repeat(64),
    createdBy: "aso-connect-publication",
    createdAt: publication.observedAt,
  };
  const dependencies = {
    connections: {
      get: vi.fn(async () =>
        overrides.connection === undefined ? connection : overrides.connection,
      ),
    },
    listings: {
      requireCurrentProposal: vi.fn(
        async () => overrides.currentProposal ?? proposal,
      ),
      recordCollectedSnapshot: vi.fn(
        async (_applicationId, evidence, input) => {
          recorded.push({ evidence, input });
          return {
            ...snapshot,
            evidenceIds: input.evidenceIds,
            content: input.content,
          };
        },
      ),
    },
    loadApplication: vi.fn(async () =>
      overrides.application === undefined
        ? {
            companyId,
            status: "active",
            controls: {
              externalActionsEnabled: true,
              modelActionsEnabled: true,
              publishingEnabled: true,
            },
            configuration,
          }
        : overrides.application,
    ),
    loadSecret: vi.fn(overrides.loadSecret ?? (() => "secret-json")),
    publish: vi.fn(overrides.publish ?? (async () => publication)),
    now: () => new Date("2026-09-09T12:05:01Z"),
  };
  return {
    action: overrides.action ?? buildAction(),
    adapter: createAsoConnectPublicationActionAdapter(dependencies),
    dependencies,
    recorded,
  };
}

describe("ASO Connect publication external action", () => {
  it("rehydrates approved state and persists readback evidence plus snapshot", async () => {
    const test = harness();
    await expect(
      test.adapter.execute({
        action: test.action,
        idempotencyKey: test.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      providerReference: `${bundleId}:${proposalId}`,
      response: {
        publication: { kind: "metadata_publication" },
        snapshotId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        resultingRevisionSha256: "d".repeat(64),
      },
    });
    expect(test.dependencies.publish).toHaveBeenCalledExactlyOnceWith({
      proposal,
      bundleId,
      secretJson: "secret-json",
    });
    expect(test.recorded).toHaveLength(1);
    expect(test.recorded[0]).toMatchObject({
      evidence: {
        applicationId,
        source: "aso:aso_connect:metadata_publication",
        causationId: test.action.id,
        sensitivity: "internal",
      },
      input: {
        platform: "apple_app_store",
        externalAppId: appleAppId,
        evidenceIds: [expect.any(String)],
        content: {
          localizations: [
            expect.objectContaining({ subtitle: "Mindful microdosing" }),
          ],
        },
      },
    });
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

    const disabled = harness({
      application: {
        companyId,
        status: "active",
        controls: {
          externalActionsEnabled: true,
          modelActionsEnabled: true,
          publishingEnabled: false,
        },
        configuration,
      },
    });
    await expect(
      disabled.adapter.execute({
        action: disabled.action,
        idempotencyKey: disabled.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_disabled" });

    const unauthorized = harness({
      connection: { ...connection, grantedScopes: [asoConnectValidationScope] },
    });
    await expect(
      unauthorized.adapter.execute({
        action: unauthorized.action,
        idempotencyKey: unauthorized.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: "publication_connection_unauthorized" });
  });

  it("maps provider outages to retry and ambiguous writes to reconciliation", async () => {
    const outage = harness({
      publish: async () => {
        throw new AsoConnectError("offline", "unavailable", true);
      },
    });
    await expect(
      outage.adapter.execute({
        action: outage.action,
        idempotencyKey: outage.action.idempotencyKey,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ retryable: true, outcomeUnknown: false });

    const ambiguous = harness({
      publish: async () => {
        throw new AsoConnectError(
          "readback missing",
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
