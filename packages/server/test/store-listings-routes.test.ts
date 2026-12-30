import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import {
  StoreListingProposalSchema,
  StoreListingSnapshotSchema,
} from "@lantern/contracts";
import {
  StoreListingConflictError,
  type ApplicationStore,
  type DatabaseClient,
  type StoreListingStore,
} from "@lantern/db";
import type { AuditStore } from "@lantern/observability";
import { createApp } from "../src/app.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const evidenceId = "22222222-2222-4222-8222-222222222222";
const actor = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};
const content = {
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: "Mindful routines",
      shortDescription: null,
      fullDescription: "Build a consistent routine.",
      promotionalText: null,
      keywords: ["routine"],
      releaseNotes: null,
    },
  ],
  screenshots: [],
  rating: { average: 4.5, count: 20 },
  reviews: [],
};
const snapshot = StoreListingSnapshotSchema.parse({
  id: "33333333-3333-4333-8333-333333333333",
  applicationId,
  platform: "google_play",
  externalAppId: "com.example.spore",
  version: 1,
  sourceRevision: "play-edit-1",
  revisionSha256: "a".repeat(64),
  content,
  sourceUpdatedAt: null,
  collectedAt: "2026-09-06T10:00:00.000Z",
  evidenceIds: [evidenceId],
  createdBy: actor.user.id,
  createdAt: "2026-09-06T10:00:01.000Z",
});
const proposal = StoreListingProposalSchema.parse({
  id: "44444444-4444-4444-8444-444444444444",
  applicationId,
  platform: snapshot.platform,
  externalAppId: snapshot.externalAppId,
  baseSnapshotId: snapshot.id,
  baseRevisionSha256: snapshot.revisionSha256,
  targetContent: content,
  targetContentSha256: "b".repeat(64),
  diff: [
    {
      type: "CHANGE",
      path: ["localizations", 0, "subtitle"],
      oldValue: "Mindful routines",
      value: "A mindful routine",
    },
  ],
  evidenceIds: [evidenceId],
  opportunityIds: [],
  status: "current",
  createdBy: actor.user.id,
  createdAt: "2026-09-06T10:05:00.000Z",
});

function harness() {
  const store = {
    requireSnapshot: vi.fn(async () => snapshot),
    latestSnapshot: vi.fn(async () => null),
    listSnapshots: vi.fn(async () => [snapshot]),
    recordSnapshot: vi.fn(async () => snapshot),
    recordCollectedSnapshot: vi.fn(async () => snapshot),
    listProposals: vi.fn(async () => [proposal]),
    createProposal: vi.fn(async () => proposal),
    requireProposal: vi.fn(async () => proposal),
    requireCurrentProposal: vi.fn(async () => proposal),
  } satisfies StoreListingStore;
  const audit = {
    record: vi.fn(async () => {}),
    search: vi.fn(),
    purgeOlderThan: vi.fn(),
  } satisfies AuditStore;
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  const applicationStore = {
    companyId: vi.fn(async () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    list: vi.fn(async () => []),
  } as unknown as ApplicationStore;
  return {
    store,
    audit,
    app: createApp({
      database: sqlFixtureDatabase(sql),
      applicationStore,
      storeListingStore: store,
      audit,
      sessionResolver: async () => actor,
      trustedOrigins: ["https://trusted.example"],
    }),
  };
}

describe("store listing routes", () => {
  it("lists only the requested application and provider listing", async () => {
    const { app, store } = harness();
    const response = await request(app).get(
      `/api/applications/${applicationId}/store-listings/snapshots?platform=google_play&externalAppId=com.example.spore`,
    );

    expect(response.status).toBe(200);
    expect(response.body.snapshots).toEqual([snapshot]);
    expect(store.listSnapshots).toHaveBeenCalledWith(applicationId, {
      platform: "google_play",
      externalAppId: "com.example.spore",
    });
  });

  it("records snapshots and proposals as the authenticated operator", async () => {
    const { app, store, audit } = harness();
    const recorded = await request(app)
      .post(`/api/applications/${applicationId}/store-listings/snapshots`)
      .set("Origin", "https://trusted.example")
      .send({
        requestId: "snapshot-request-001",
        platform: snapshot.platform,
        externalAppId: snapshot.externalAppId,
        sourceRevision: snapshot.sourceRevision,
        sourceUpdatedAt: null,
        collectedAt: snapshot.collectedAt,
        evidenceIds: snapshot.evidenceIds,
        content,
      });
    expect(recorded.status).toBe(201);
    expect(store.recordSnapshot).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ sourceRevision: "play-edit-1" }),
      actor.user.id,
    );

    const proposed = await request(app)
      .post(`/api/applications/${applicationId}/store-listings/proposals`)
      .set("Origin", "https://trusted.example")
      .send({
        requestId: "proposal-request-001",
        platform: snapshot.platform,
        externalAppId: snapshot.externalAppId,
        expectedBaseRevisionSha256: snapshot.revisionSha256,
        evidenceIds: snapshot.evidenceIds,
        opportunityIds: [],
        targetContent: content,
      });
    expect(proposed.status).toBe(201);
    expect(store.createProposal).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({
        expectedBaseRevisionSha256: snapshot.revisionSha256,
      }),
      actor.user.id,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "store_listing.proposal_created" }),
    );
  });

  it("rejects an unlocalized screenshot before invoking the store", async () => {
    const { app, store, audit } = harness();
    const response = await request(app)
      .post(`/api/applications/${applicationId}/store-listings/snapshots`)
      .set("Origin", "https://trusted.example")
      .send({
        requestId: "snapshot-invalid-locale",
        platform: snapshot.platform,
        externalAppId: snapshot.externalAppId,
        sourceRevision: snapshot.sourceRevision,
        collectedAt: snapshot.collectedAt,
        evidenceIds: snapshot.evidenceIds,
        content: {
          ...content,
          screenshots: [
            {
              locale: "de-DE",
              artifactId: "55555555-5555-4555-8555-555555555555",
              deviceClass: "phone",
              position: 0,
              contentSha256: "c".repeat(64),
            },
          ],
        },
      });
    expect(response.status).toBe(400);
    expect(store.recordSnapshot).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    "Store listing changed after analysis",
    "Store listing evidence must remain current and eligible for model use",
    "Store listing screenshots must match application artifact digests and safe image metadata",
  ])("surfaces readiness refusal as a policy conflict: %s", async (message) => {
    const { app, store } = harness();
    store.requireCurrentProposal.mockRejectedValueOnce(
      new StoreListingConflictError(message),
    );

    const response = await request(app).get(
      `/api/applications/${applicationId}/store-listings/proposals/${proposal.id}/current`,
    );

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: "StoreListingConflictError",
      message,
    });
    expect(store.requireCurrentProposal).toHaveBeenCalledWith(
      applicationId,
      proposal.id,
    );
  });
});
