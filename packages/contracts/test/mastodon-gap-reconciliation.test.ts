import { describe, expect, it } from "vitest";
import { dispatchGapFixture } from "../../../test-support/mastodon-dispatch-gap-fixture.js";
import {
  MastodonReconciliationInputSchema,
  MastodonReconciliationRecordSchema,
  MastodonRecoveryReadInputSchema,
} from "../src/mastodon-reconciliation.js";

const gap = dispatchGapFixture();
const input = {
  applicationId: gap.applicationId,
  companyId: gap.companyId,
  actionId: gap.input.actionId,
  leaseId: gap.started.leaseId,
  attempt: gap.started.attempt,
  dispatchSequence: gap.started.dispatchSequence,
  requestSha256: gap.started.requestSha256,
  id: "99999999-9999-4999-8999-999999999999",
  dispatchStartedId: gap.started.id,
  providerResultId: null,
  dispatchGapId: gap.evidenceId,
  outcome: "no_match",
  readStartedAt: "2026-10-08T12:02:01.000Z",
  readCompletedAt: "2026-10-08T12:02:02.000Z",
  windowStartedAt: "2026-10-08T11:59:30.000Z",
  windowEndedAt: "2026-10-08T12:02:00.000Z",
  candidateCount: 0,
  matchingCandidateCount: 0,
  responseSha256: "a".repeat(64),
  targetTextSha256: "b".repeat(64),
  observedStatusId: null,
  observedStatusSha256: null,
  failureKind: null,
};
describe("source-aware Mastodon observations", () => {
  it("requires exactly one immutable source, without fabricating a provider result", () => {
    expect(
      MastodonReconciliationInputSchema.parse(input).providerResultId,
    ).toBeNull();
    expect(() =>
      MastodonReconciliationInputSchema.parse({
        ...input,
        dispatchGapId: null,
      }),
    ).toThrow();
    expect(() =>
      MastodonReconciliationInputSchema.parse({
        ...input,
        providerResultId: gap.started.id,
      }),
    ).toThrow();
    expect(
      MastodonReconciliationInputSchema.parse({
        ...input,
        dispatchGapId: null,
        providerResultId: gap.started.id,
      }).dispatchGapId,
    ).toBeNull();
  });
  it("binds record versions to diagnostic-only gap provenance", () => {
    const record = {
      ...gap.started,
      ...input,
      phase: "reconciliation_observed",
      version: "mastodon_reconciliation_observation_v2",
      recordedAt: input.readCompletedAt,
      sourceClaim: true,
      dispatchPermissionGranted: false,
      replayPermissionGranted: false,
    };
    expect(MastodonReconciliationRecordSchema.parse(record).dispatchGapId).toBe(
      gap.evidenceId,
    );
    expect(() =>
      MastodonReconciliationRecordSchema.parse({
        ...record,
        version: "mastodon_reconciliation_observation_v1",
      }),
    ).toThrow();
    expect(() =>
      MastodonReconciliationRecordSchema.parse({
        ...record,
        dispatchPermissionGranted: true,
      }),
    ).toThrow();
    expect(() =>
      MastodonReconciliationRecordSchema.parse({
        ...record,
        providerResultId: gap.started.id,
        dispatchGapId: null,
      }),
    ).toThrow();
    const legacy = Object.fromEntries(
      Object.entries(record).filter(([key]) => key !== "dispatchGapId"),
    );
    legacy.version = "mastodon_reconciliation_observation_v1";
    legacy.providerResultId = gap.started.id;
    expect(MastodonReconciliationRecordSchema.parse(legacy)).toEqual(legacy);
  });
  it("accepts a scoped source identifier, never caller-authored observations", () => {
    const request = {
      requestId: input.id,
      actionId: input.actionId,
      dispatchStartedId: input.dispatchStartedId,
      dispatchGapId: gap.evidenceId,
      reason: "Investigate unanswered intent",
    };
    expect(MastodonRecoveryReadInputSchema.parse(request).dispatchGapId).toBe(
      gap.evidenceId,
    );
    expect(() =>
      MastodonRecoveryReadInputSchema.parse({
        ...request,
        outcome: "unique_candidate",
      }),
    ).toThrow();
    expect(() =>
      MastodonRecoveryReadInputSchema.parse({
        ...request,
        dispatchGapId: "not-a-uuid",
      }),
    ).toThrow();
  });
});
