import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  StoreListingSnapshotIdSchema,
  EvidenceIdSchema,
  ApplicationConfigurationSchema,
  StoreListingSnapshotSchema,
} from "@lantern/contracts";
import {
  canonicalSha256,
  PostgresLifecycleStore,
  PostgresStoreConversionPlanStore,
  StoreConversionPlanError,
  PostgresStoreListingStore,
  type DatabaseClient,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import type { Run } from "@lantern/company-model";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import { prepareGrowthMissionExperiment } from "../src/growth-mission-experiment.js";
import { deterministicUuid } from "../src/deterministic-id.js";

afterEach(() => vi.restoreAllMocks());
function setup() {
  const preparePlan = vi
    .spyOn(PostgresStoreConversionPlanStore.prototype, "prepare")
    .mockResolvedValue({} as never);
  const app = {
    id: randomUUID(),
    companyId: randomUUID(),
    configuration: ApplicationConfigurationSchema.parse({
      productSummary: "Grow journal",
      verifiedProductClaims: ["Journal mushroom grows"],
      stores: { googlePlayPackage: "org.example.grow" },
    }),
  } as ApplicationExecutionState;
  const research = {
    id: randomUUID(),
    applicationId: app.id,
    companyId: app.companyId,
    status: "completed",
    output: { lifecycleCandidates: { hypotheses: [{ key: "positioning" }] } },
  } as unknown as Run;
  const snapshot = StoreListingSnapshotSchema.parse({
    id: randomUUID(),
    applicationId: app.id,
    platform: "google_play",
    externalAppId: "org.example.grow",
    sourceRevision: "listing-v1",
    revisionSha256: "a".repeat(64),
    version: 1,
    collectedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    createdBy: "collector",
    evidenceIds: [randomUUID()],
    content: {
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Grow App",
          shortDescription: "Original wording",
        },
      ],
    },
  });
  const hypothesis = {
    id: deterministicUuid(`${research.id}:hypothesis:positioning`),
    opportunityIds: [randomUUID()],
  };
  vi.spyOn(
    PostgresStoreListingStore.prototype,
    "latestSnapshot",
  ).mockResolvedValue(snapshot);
  const proposalId = randomUUID();
  const savedProposals = vi
    .spyOn(PostgresStoreListingStore.prototype, "listProposals")
    .mockResolvedValue([]);
  const proposal = vi
    .spyOn(PostgresStoreListingStore.prototype, "createProposal")
    .mockResolvedValue({
      id: proposalId,
      createdAt: "2026-10-27T12:00:00.000Z",
    } as never);
  const context = { hypotheses: [hypothesis], experiments: [] };
  vi.spyOn(PostgresLifecycleStore.prototype, "snapshot").mockResolvedValue(
    context as never,
  );
  const create = vi
    .spyOn(PostgresLifecycleStore.prototype, "createExperiment")
    .mockImplementation(async (value) => value);
  const baseline = { id: randomUUID(), value: "0.2", series_id: randomUUID() };
  const sql = vi.fn().mockResolvedValue([baseline]);
  const db = { sql } as unknown as DatabaseClient;
  const missionId = randomUUID();
  const tick = () =>
    prepareGrowthMissionExperiment(
      db,
      createLogger({ service: "test", level: "silent" }),
      app,
      missionId,
      research,
    );
  return {
    preparePlan,
    app,
    research,
    snapshot,
    hypothesis,
    proposal,
    proposalId,
    savedProposals,
    create,
    sql,
    baseline,
    context,
    tick,
  };
}

describe("automatic mission experiment preparation", () => {
  it("retains canonical proposal and experiment when refreshed evidence has the same listing revision", async () => {
    const h = setup();
    const first = await h.tick();
    const saved = h.create.mock.calls[0]![0];
    h.context.experiments.push(saved as never);
    const targetContent = h.proposal.mock.calls[0]![1].targetContent;
    h.savedProposals.mockResolvedValue([
      {
        id: h.proposalId,
        applicationId: h.app.id,
        status: "current",
        baseRevisionSha256: h.snapshot.revisionSha256,
        targetContentSha256: canonicalSha256(targetContent),
      },
    ] as never);
    h.snapshot.id = StoreListingSnapshotIdSchema.parse(randomUUID());
    h.snapshot.evidenceIds = [EvidenceIdSchema.parse(randomUUID())];
    h.proposal.mockClear();
    h.create.mockClear();
    const second = await h.tick();
    expect(second.listingProposalId).toBe(first.listingProposalId);
    expect(second.experimentId).toBe(first.experimentId);
    expect(h.proposal).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });
  it("uses a new receipt for a refreshed snapshot when no experiment has yet claimed the earlier intent", async () => {
    const h = setup();
    h.sql.mockResolvedValue([]);
    await h.tick();
    const firstKey = h.proposal.mock.calls[0]![1].requestId;
    h.snapshot.id = StoreListingSnapshotIdSchema.parse(randomUUID());
    h.snapshot.evidenceIds = [EvidenceIdSchema.parse(randomUUID())];
    await h.tick();
    expect(h.proposal.mock.calls[1]![1].requestId).not.toBe(firstKey);
  });
  it("automatically prepares the exact saved experiment plan, but never binds or launches it", async () => {
    const h = setup();
    const result = await h.tick();
    expect(h.preparePlan).toHaveBeenCalledWith(
      h.app.id,
      result.experimentId,
      expect.objectContaining({ type: "system", id: "growth-mission" }),
    );
    expect(result.requests.map((r) => r.key)).toContain("experiment_approval");
    expect(h.create.mock.calls[0]?.[0].status).toBe("draft");
  });
  it.each([false, true])(
    "does not mark a failed plan ready with an existing experiment=%s",
    async (existing) => {
      const h = setup();
      if (existing) {
        await h.tick();
        h.context.experiments.push(h.create.mock.calls[0]![0] as never);
        h.savedProposals.mockResolvedValue([
          {
            id: h.proposalId,
            applicationId: h.app.id,
            status: "current",
            baseRevisionSha256: h.snapshot.revisionSha256,
            targetContentSha256: canonicalSha256(
              h.proposal.mock.calls[0]![1].targetContent,
            ),
          },
        ] as never);
      }
      h.preparePlan.mockRejectedValueOnce(
        new StoreConversionPlanError(
          "Complete same-source counts are required",
        ),
      );
      const result = await h.tick();
      expect(result.requests.map((r) => r.key)).toEqual([
        "measurement_baseline",
      ]);
      expect(result.experimentId).toBeNull();
      expect(result.requests[0]).toMatchObject({ kind: "system_failure" });
      expect(result.requests[0]?.reason).not.toContain("same-source counts");
    },
  );
  it("saves only a verified-claim diff and a draft, with provenance and no publication", async () => {
    const h = setup();
    const result = await h.tick();
    expect(h.proposal).toHaveBeenCalledWith(
      h.app.id,
      expect.objectContaining({
        expectedBaseRevisionSha256: "a".repeat(64),
        evidenceIds: h.snapshot.evidenceIds,
        opportunityIds: h.hypothesis.opportunityIds,
        targetContent: expect.objectContaining({
          localizations: [
            expect.objectContaining({
              name: "Grow App",
              shortDescription: "Journal mushroom grows",
            }),
          ],
        }),
      }),
      "growth-mission",
    );
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: h.app.id,
        hypothesisId: h.hypothesis.id,
        status: "draft",
        decision: "pending",
        baseline: 0.2,
        target: 0.22,
        minimumSample: 100,
        timeboxDays: 28,
        budgetLimitMicros: "0",
        autonomyLevel: "L1",
      }),
      expect.objectContaining({ type: "system", id: "growth-mission" }),
      { idempotent: true },
    );
    expect(result.listingProposalId).toBe(h.proposalId);
    expect(result.experimentId).toBeTruthy();
    expect(result.requests[0]?.key).toBe("experiment_approval");
    await h.tick();
    expect(h.create.mock.calls[1]?.[0]).toEqual(h.create.mock.calls[0]?.[0]);
  });
  it("keeps the listing proposal but asks for real conversion rather than fabricating a baseline", async () => {
    const h = setup();
    h.sql.mockResolvedValue([]);
    const result = await h.tick();
    expect(result.listingProposalId).toBe(h.proposalId);
    expect(result.experimentId).toBeNull();
    expect(result.requests[0]?.key).toBe("measurement_baseline");
    expect(h.create).not.toHaveBeenCalled();
  });
  it.each(["-0.1", "1", "NaN"])(
    "refuses an invalid conversion baseline %s",
    async (value) => {
      const h = setup();
      h.sql.mockResolvedValue([{ ...h.baseline, value }]);
      expect((await h.tick()).experimentId).toBeNull();
      expect(h.create).not.toHaveBeenCalled();
    },
  );
  it("refuses ambiguous populations and unknown hypotheses", async () => {
    const h = setup();
    h.sql.mockResolvedValue([
      h.baseline,
      { ...h.baseline, series_id: randomUUID() },
    ]);
    expect((await h.tick()).experimentId).toBeNull();
    h.context.hypotheses = [];
    h.proposal.mockClear();
    expect((await h.tick()).requests[0]?.key).toBe("stage_failure");
    expect(h.proposal).not.toHaveBeenCalled();
  });
  it("refuses foreign research, unverified wording, stale snapshots and unchanged text", async () => {
    const h = setup();
    h.research.applicationId = randomUUID();
    await expect(h.tick()).rejects.toThrow("scope/state mismatch");
    h.research.applicationId = h.app.id;
    h.app.configuration.verifiedProductClaims = [];
    expect((await h.tick()).listingProposalId).toBeNull();
    h.app.configuration.verifiedProductClaims = ["x".repeat(81)];
    expect((await h.tick()).requests[0]?.key).toBe("verified_claims");
    h.app.configuration.verifiedProductClaims = ["Original wording"];
    expect((await h.tick()).listingProposalId).toBeNull();
    h.app.configuration.verifiedProductClaims = ["Journal mushroom grows"];
    h.snapshot.collectedAt = "2020-01-01T00:00:00.000Z";
    expect((await h.tick()).listingProposalId).toBeNull();
    expect(h.proposal).not.toHaveBeenCalled();
  });
});
