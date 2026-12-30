import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import {
  ExternalActionTriageInputSchema,
  ExternalActionTriageSchema,
  type ExternalActionTriageInput,
} from "../../contracts/src/external-action-triage.js";
import { dispatchGapFixture } from "../../../test-support/mastodon-dispatch-gap-fixture.js";
import {
  classifyExternalActionTriage,
  parseExternalActionTriage,
} from "../src/external-action-triage.js";
import { externalActionTriageFixture } from "../../../test-support/external-action-triage-fixture.js";
function input(): ExternalActionTriageInput {
  const f = externalActionTriageFixture();
  return {
    currentAction: f.currentAction,
    lastFailureCode: f.lastFailureCode,
    currentAttemptAdmissions: f.currentAttemptAdmissions,
    hasOlderCurrentAttemptAdmissions: f.hasOlderCurrentAttemptAdmissions,
    currentAttemptDispatches: f.currentAttemptDispatches,
    hasOlderCurrentAttemptDispatches: f.hasOlderCurrentAttemptDispatches,
    currentAttemptReconciliations: f.currentAttemptReconciliations,
    hasOlderCurrentAttemptReconciliations:
      f.hasOlderCurrentAttemptReconciliations,
    currentAttemptDispatchGaps: f.currentAttemptDispatchGaps,
    hasOlderCurrentAttemptDispatchGaps: f.hasOlderCurrentAttemptDispatchGaps,
  };
}
function receipt(i: ExternalActionTriageInput, admitted = true) {
  return {
    id: randomUUID(),
    applicationId: i.currentAction.applicationId,
    companyId: i.currentAction.companyId,
    actionId: i.currentAction.id,
    requestSha256: i.currentAction.requestSha256,
    attempt: i.currentAction.attemptCount,
    leaseId: randomUUID(),
    dispatchSequence: 1,
    evaluatedAt: "2026-10-07T12:00:00.000Z",
    admitted,
  };
}
describe("bounded Mastodon checkpoint triage", () => {
  it("keeps a scoped gap as local uncertainty and refuses stale, foreign or duplicate history", () => {
    const g = dispatchGapFixture();
    const i = input();
    i.currentAction = {
      ...i.currentAction,
      id: g.input.actionId,
      companyId: g.companyId,
      requestSha256: g.started.requestSha256,
      attemptCount: g.started.attempt,
      status: "reconciling",
    };
    i.lastFailureCode = "mastodon_dispatch_result_missing";
    i.currentAttemptAdmissions = [
      { ...receipt(i), id: g.started.admissionId, leaseId: g.started.leaseId },
    ];
    i.currentAttemptDispatches = [g.started];
    i.currentAttemptDispatchGaps = [g];
    expect(
      ExternalActionTriageInputSchema.parse(i).currentAttemptDispatchGaps,
    ).toEqual([g]);
    expect(classifyExternalActionTriage(i)).toBe("reconciliation_required");
    const foreign = randomUUID();
    for (const badGap of [
      {
        ...g,
        companyId: foreign,
        started: { ...g.started, companyId: foreign },
      },
      {
        ...g,
        applicationId: foreign,
        started: { ...g.started, applicationId: foreign },
      },
      {
        ...g,
        input: { ...g.input, actionId: foreign },
        started: { ...g.started, actionId: foreign },
      },
      { ...g, started: { ...g.started, attempt: g.started.attempt + 1 } },
      { ...g, started: { ...g.started, requestSha256: "b".repeat(64) } },
    ])
      expect(
        ExternalActionTriageInputSchema.safeParse({
          ...i,
          currentAttemptDispatchGaps: [badGap],
        }).success,
      ).toBe(false);
    expect(
      ExternalActionTriageInputSchema.safeParse({
        ...i,
        currentAttemptDispatchGaps: [g, g],
      }).success,
    ).toBe(false);
    expect(
      ExternalActionTriageInputSchema.safeParse({
        ...i,
        hasOlderCurrentAttemptDispatchGaps: true,
      }).success,
    ).toBe(false);
    const view = ExternalActionTriageSchema.parse({
      ...i,
      version: "mastodon_refusal_triage_v1",
      readCompletedAt: g.recordedAt,
      classification: "reconciliation_required",
      advisoryOnly: true,
      dispatchPermissionGranted: false,
      replayPermissionGranted: false,
    });
    expect(
      parseExternalActionTriage(
        i.currentAction.applicationId,
        i.currentAction.id,
        view,
      ),
    ).toEqual(view);
    expect(view.currentAttemptDispatchGaps[0]!.providerOutcomeKnown).toBe(
      false,
    );
  });
  it("fails closed when either dispatch snapshot field is omitted", () => {
    const i = input();
    expect(
      ExternalActionTriageInputSchema.safeParse({
        ...i,
        currentAttemptDispatches: undefined,
      }).success,
    ).toBe(false);
    expect(
      ExternalActionTriageInputSchema.safeParse({
        ...i,
        hasOlderCurrentAttemptDispatches: undefined,
      }).success,
    ).toBe(false);
  });
  it("refuses missing gap snapshots instead of converting unknown history into observed zero", () => {
    const i = input();
    for (const missing of [
      { ...i, currentAttemptDispatchGaps: undefined },
      { ...i, hasOlderCurrentAttemptDispatchGaps: undefined },
    ]) {
      expect(ExternalActionTriageInputSchema.safeParse(missing).success).toBe(
        false,
      );
      expect(() =>
        classifyExternalActionTriage(
          missing as unknown as ExternalActionTriageInput,
        ),
      ).toThrow();
    }
  });
  it("keeps reviewed uncertainty ahead of truncated dispatch inference", () => {
    const i = input();
    i.currentAttemptAdmissions = Array.from({ length: 25 }, () => receipt(i));
    i.currentAttemptDispatches = i.currentAttemptAdmissions.flatMap((r) => {
      const s = {
        id: randomUUID(),
        applicationId: r.applicationId,
        companyId: r.companyId,
        actionId: r.actionId,
        admissionId: r.id,
        leaseId: r.leaseId,
        attempt: r.attempt,
        dispatchSequence: r.dispatchSequence,
        requestSha256: r.requestSha256,
        recordedAt: r.evaluatedAt,
        phase: "dispatch_started" as const,
      };
      return [
        s,
        {
          ...s,
          phase: "provider_result" as const,
          id: randomUUID(),
          startedId: s.id,
          outcome: "definite_rejection" as const,
          failureKind: "rate_limit" as const,
          statusCode: 429,
          responseSha256: null,
        },
      ];
    });
    i.hasOlderCurrentAttemptDispatches = true;
    i.lastFailureCode = "social_publication_outcome_unknown";
    expect(classifyExternalActionTriage(i)).toBe("reconciliation_required");
    i.lastFailureCode = "unrecognized";
    expect(classifyExternalActionTriage(i)).toBe("unclassified_failure");
  });
  it("treats an unfinished dispatch as unknown even after a generic failure", () => {
    const i = input();
    const r = receipt(i);
    i.currentAttemptAdmissions = [r];
    i.currentAttemptDispatches = [
      {
        applicationId: r.applicationId,
        companyId: r.companyId,
        actionId: r.actionId,
        requestSha256: r.requestSha256,
        leaseId: r.leaseId,
        attempt: r.attempt,
        dispatchSequence: r.dispatchSequence,
        phase: "dispatch_started",
        admissionId: r.id,
        id: randomUUID(),
        recordedAt: r.evaluatedAt,
      },
    ];
    i.lastFailureCode = null;
    expect(classifyExternalActionTriage(i)).toBe("reconciliation_required");
    const s = i.currentAttemptDispatches[0]!;
    i.currentAttemptDispatches.push({
      ...s,
      phase: "provider_result",
      id: randomUUID(),
      startedId: s.id,
      outcome: "uncertain",
      failureKind: "network",
      statusCode: null,
      responseSha256: null,
    });
    expect(classifyExternalActionTriage(i)).toBe("reconciliation_required");
    i.currentAction.status = "succeeded";
    expect(classifyExternalActionTriage(i)).toBe("no_recorded_failure");
  });
  it("rejects checkpoint scope drift, orphan result and invented admission", () => {
    const i = input();
    const r = receipt(i);
    i.currentAttemptAdmissions = [r];
    const s = {
      id: randomUUID(),
      applicationId: r.applicationId,
      companyId: r.companyId,
      actionId: r.actionId,
      requestSha256: r.requestSha256,
      attempt: r.attempt,
      leaseId: r.leaseId,
      dispatchSequence: r.dispatchSequence,
      admissionId: r.id,
      recordedAt: r.evaluatedAt,
      phase: "dispatch_started" as const,
    };
    for (const patch of [
      { applicationId: randomUUID() },
      { companyId: randomUUID() },
      { actionId: randomUUID() },
      { attempt: 2 },
      { admissionId: randomUUID() },
      { leaseId: randomUUID() },
      { dispatchSequence: 2 },
    ])
      expect(
        ExternalActionTriageInputSchema.safeParse({
          ...i,
          currentAttemptDispatches: [{ ...s, ...patch }],
        }).success,
      ).toBe(false);
    expect(
      ExternalActionTriageInputSchema.safeParse({
        ...i,
        currentAttemptDispatches: [
          {
            ...s,
            phase: "provider_result",
            startedId: randomUUID(),
            outcome: "response_recorded",
            failureKind: null,
            statusCode: null,
            responseSha256: "a".repeat(64),
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      ExternalActionTriageInputSchema.safeParse({
        ...i,
        currentAttemptDispatches: [s, s],
      }).success,
    ).toBe(false);
  });
  it("distinguishes preflight-class failure, refusal and failure after a recorded admission", () => {
    const i = input();
    expect(classifyExternalActionTriage(i)).toBe("preflight_class_failure");
    i.currentAttemptAdmissions = [receipt(i)];
    expect(classifyExternalActionTriage(i)).toBe("post_admission_failure");
    i.lastFailureCode = "social_publication_admission_refused";
    i.currentAttemptAdmissions.push({
      ...receipt(i, false),
      dispatchSequence: 2,
    });
    expect(classifyExternalActionTriage(i)).toBe("admission_refused");
  });
  it("does not infer a policy refusal from an absent/replayed receipt", () => {
    const i = input();
    i.lastFailureCode = "social_publication_admission_refused";
    expect(classifyExternalActionTriage(i)).toBe("unclassified_failure");
    i.lastFailureCode = "social_publication_admission_replay";
    expect(classifyExternalActionTriage(i)).toBe("unclassified_failure");
    i.currentAttemptAdmissions = [receipt(i)];
    expect(classifyExternalActionTriage(i)).toBe("post_admission_failure");
  });
  it.each([
    "social_publication_outcome_unknown",
    "social_publication_evidence_unrecorded",
    "social_publication_commit_unresolved",
    "execution_lease_expired",
    "execution_timeout",
  ] as const)(
    "keeps uncertain %s reconciliation-required even without receipts",
    (code) => {
      const i = input();
      i.lastFailureCode = code;
      expect(classifyExternalActionTriage(i)).toBe("reconciliation_required");
      i.currentAttemptAdmissions = [receipt(i)];
      expect(classifyExternalActionTriage(i)).toBe("reconciliation_required");
    },
  );
  it.each(["executing", "reconciling", "succeeded"] as const)(
    "current %s state wins over old metadata",
    (status) => {
      const i = input();
      i.currentAction.status = status;
      expect(classifyExternalActionTriage(i)).toBe(
        {
          executing: "in_progress",
          reconciling: "reconciliation_required",
          succeeded: "no_recorded_failure",
        }[status],
      );
    },
  );
  it("preserves unknown or absent failure evidence without guessing", () => {
    const i = input();
    i.lastFailureCode = "unrecognized";
    expect(classifyExternalActionTriage(i)).toBe("unclassified_failure");
    i.lastFailureCode = "mastodon_network";
    expect(classifyExternalActionTriage(i)).toBe("unclassified_failure");
    i.lastFailureCode = null;
    expect(classifyExternalActionTriage(i)).toBe("unclassified_failure");
    i.currentAction.status = "approved";
    expect(classifyExternalActionTriage(i)).toBe("no_recorded_failure");
  });
  it("refuses truncated sets and stale, foreign or duplicate references", () => {
    const i = input();
    i.currentAttemptAdmissions = Array.from({ length: 25 }, () => receipt(i));
    i.hasOlderCurrentAttemptAdmissions = true;
    expect(classifyExternalActionTriage(i)).toBe("unclassified_failure");
    for (const patch of [
      { attempt: 2 },
      { applicationId: randomUUID() },
      { companyId: randomUUID() },
      { actionId: randomUUID() },
      { requestSha256: "b".repeat(64) },
    ])
      expect(
        ExternalActionTriageInputSchema.safeParse({
          ...i,
          hasOlderCurrentAttemptAdmissions: false,
          currentAttemptAdmissions: [{ ...receipt(i), ...patch }],
        }).success,
      ).toBe(false);
    const r = receipt(i);
    expect(() =>
      classifyExternalActionTriage({
        ...i,
        currentAttemptAdmissions: [r, r],
        hasOlderCurrentAttemptAdmissions: false,
      }),
    ).toThrow();
    expect(() =>
      classifyExternalActionTriage({ ...i, currentAttemptAdmissions: [] }),
    ).toThrow();
  });
  it("binds injected scope and classification and rejects hidden data and authority", () => {
    const f = externalActionTriageFixture();
    expect(
      parseExternalActionTriage(
        f.currentAction.applicationId,
        f.currentAction.id,
        f,
      ),
    ).toEqual(f);
    expect(() =>
      parseExternalActionTriage(randomUUID(), f.currentAction.id, f),
    ).toThrow("scope mismatch");
    expect(() =>
      parseExternalActionTriage(f.currentAction.applicationId, randomUUID(), f),
    ).toThrow("scope mismatch");
    expect(() =>
      parseExternalActionTriage(
        f.currentAction.applicationId,
        f.currentAction.id,
        { ...f, classification: "no_recorded_failure" },
      ),
    ).toThrow("classification mismatch");
    for (const raw of [
      { ...f, dispatchPermissionGranted: true },
      { ...f, replayPermissionGranted: true },
      { ...f, lastFailureCode: "private-error-string" },
      {
        ...f,
        currentAction: { ...f.currentAction, response: { secret: "hidden" } },
      },
    ])
      expect(ExternalActionTriageSchema.safeParse(raw).success).toBe(false);
  });
});
