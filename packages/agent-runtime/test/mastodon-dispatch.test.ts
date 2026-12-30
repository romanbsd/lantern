import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { MastodonError } from "@lantern/adapters";
import {
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonInvocationSettlementSchema,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { createLogger } from "@lantern/observability";
import { actionAutonomyFixture } from "../../../test-support/external-action-autonomy-fixture.js";
import { createMastodonDispatchRecorder } from "../src/mastodon-dispatch.js";
import type { ExternalActionAdapterContext } from "../src/external-action-runtime.js";
import type { PostgresMastodonDispatchStore } from "@lantern/db";

function fixture() {
  const { action } = actionAutonomyFixture();
  const controller = new AbortController();
  const context: ExternalActionAdapterContext = {
    action,
    idempotencyKey: action.idempotencyKey,
    signal: controller.signal,
    executionClaim: { leaseId: randomUUID(), attempt: 1 },
  };
  const events: string[] = [];
  const start = MastodonDispatchStartedSchema.parse({
    id: randomUUID(),
    applicationId: action.applicationId,
    companyId: action.companyId,
    actionId: action.id,
    admissionId: randomUUID(),
    leaseId: context.executionClaim!.leaseId,
    attempt: 1,
    dispatchSequence: 1,
    requestSha256: action.requestSha256,
    recordedAt: "2026-10-07T12:00:00.000Z",
    phase: "dispatch_started",
  });
  const begin = vi.fn<PostgresMastodonDispatchStore["begin"]>(async () => {
    events.push("start");
    return start;
  });
  const finish = vi.fn<PostgresMastodonDispatchStore["finish"]>(
    async (input) => {
      events.push("finish");
      return MastodonDispatchResultSchema.parse({
        ...start,
        ...input,
        id: randomUUID(),
        phase: "provider_result",
      });
    },
  );
  const response = {
    id: "123",
    url: "https://social.example/@fixture/123",
    uri: "https://social.example/users/fixture/statuses/123",
    content: "private fixture body",
    account: {
      id: "42",
      username: "fixture",
      acct: "fixture",
      url: "https://social.example/@fixture",
    },
    created_at: "2026-10-07T12:00:01.000Z",
  };
  const recordInvocationSettlement = vi.fn<
    PostgresMastodonDispatchStore["recordInvocationSettlement"]
  >(async (started) => {
    events.push("settled");
    return MastodonInvocationSettlementSchema.parse({
      ...started,
      id: randomUUID(),
      startedId: started.id,
      phase: "invocation_settled",
      invocationState: "settled",
      scope: "local_invocation_only",
      providerResultConfirmation: "unconfirmed",
      dispatchPermissionGranted: false,
      replayPermissionGranted: false,
    });
  });
  const invoke = vi.fn(async () => {
    events.push("invoke");
    return response;
  });
  const logger = createLogger({ service: "dispatch-test", level: "silent" });
  const errorLog = vi.spyOn(logger, "error");
  const run = (current = context) =>
    createMastodonDispatchRecorder(
      { begin, finish, recordInvocationSettlement },
      logger,
    )(current, 1, invoke);
  return {
    context,
    controller,
    start,
    begin,
    finish,
    recordInvocationSettlement,
    response,
    invoke,
    events,
    run,
    errorLog,
  };
}

const identityDrifts = [
  ["applicationId", randomUUID()],
  ["companyId", randomUUID()],
  ["actionId", randomUUID()],
  ["leaseId", randomUUID()],
  ["attempt", 2],
  ["dispatchSequence", 2],
  ["requestSha256", "f".repeat(64)],
] as const;
describe("durable Mastodon dispatch boundary", () => {
  it("does not record local settlement until an abort-ignoring invocation settles", async () => {
    const t = fixture();
    let resolveInvocation!: (value: typeof t.response) => void;
    t.invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInvocation = resolve;
        }),
    );
    t.finish.mockRejectedValue(new Error("result write unavailable"));
    const pending = t.run();
    await vi.waitFor(() => expect(t.invoke).toHaveBeenCalledTimes(1));
    t.controller.abort();
    expect(t.recordInvocationSettlement).not.toHaveBeenCalled();
    resolveInvocation(t.response);
    await expect(pending).rejects.toMatchObject({ outcomeUnknown: true });
    expect(t.recordInvocationSettlement).toHaveBeenCalledExactlyOnceWith(
      t.start,
    );
    expect(t.events).toEqual(["start", "settled"]);
  });
  it("records local rejection settlement when result persistence fails, without replay", async () => {
    const t = fixture();
    t.invoke.mockRejectedValue(
      new MastodonError("private body", "network", false, null),
    );
    t.finish.mockRejectedValue(new Error("database unavailable"));
    await expect(t.run()).rejects.toMatchObject({
      outcomeUnknown: true,
      retryable: false,
    });
    expect(t.recordInvocationSettlement).toHaveBeenCalledExactlyOnceWith(
      t.start,
    );
    expect(t.invoke).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(t.recordInvocationSettlement.mock.calls),
    ).not.toContain("private body");
  });
  it("logs failed settlement separately and preserves original uncertain outcome", async () => {
    const t = fixture();
    t.finish.mockRejectedValue(new Error("result write unavailable"));
    t.recordInvocationSettlement.mockRejectedValue(
      new Error("settlement unavailable"),
    );
    await expect(t.run()).rejects.toMatchObject({
      code: "social_publication_checkpoint_unavailable",
      outcomeUnknown: true,
    });
    expect(t.recordInvocationSettlement).toHaveBeenCalledTimes(1);
    expect(t.invoke).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(t.errorLog.mock.calls)).toContain(
      "social_publication.invocation_settlement_failed",
    );
  });
  it.each([
    ...identityDrifts,
    ["startedId", randomUUID()],
    ["admissionId", randomUUID()],
  ] as const)(
    "rejects settlement %s drift without misattributing its cause",
    async (key, value) => {
      const t = fixture();
      const persistenceError = new Error("result write unavailable");
      t.finish.mockRejectedValue(persistenceError);
      const original = t.recordInvocationSettlement.getMockImplementation()!;
      t.recordInvocationSettlement.mockImplementation(async (start) => ({
        ...(await original(start)),
        [key]: value,
      }));
      await expect(t.run()).rejects.toMatchObject({
        code: "social_publication_checkpoint_unavailable",
        outcomeUnknown: true,
        retryable: false,
      });
      const failure = t.errorLog.mock.calls.find(
        ([fields]) =>
          typeof fields === "object" &&
          fields !== null &&
          "eventType" in fields &&
          fields.eventType ===
            "social_publication.invocation_settlement_failed",
      )?.[0] as { err: Error } | undefined;
      expect(failure?.err.message).toMatch(/(scope|identity) mismatch/);
      expect(failure?.err.cause).toBeUndefined();
      expect(t.errorLog.mock.calls[0]?.[0]).toMatchObject({
        err: persistenceError,
      });
      expect(t.invoke).toHaveBeenCalledTimes(1);
      expect(t.recordInvocationSettlement).toHaveBeenCalledTimes(1);
    },
  );
  it("does not mint a settlement for a pre-invocation abort or confirmed provider result", async () => {
    const t = fixture();
    await t.run();
    expect(t.recordInvocationSettlement).not.toHaveBeenCalled();
    const aborted = fixture();
    aborted.controller.abort();
    aborted.finish.mockRejectedValue(new Error("result unavailable"));
    await expect(aborted.run()).rejects.toMatchObject({ outcomeUnknown: true });
    expect(aborted.recordInvocationSettlement).not.toHaveBeenCalled();
    expect(aborted.invoke).not.toHaveBeenCalled();
  });
  it("persists intent before invocation, then only a safe response digest", async () => {
    const t = fixture();
    expect(await t.run()).toEqual(t.response);
    expect(t.events).toEqual(["start", "invoke", "finish"]);
    expect(t.finish).toHaveBeenCalledWith({
      applicationId: t.start.applicationId,
      startedId: t.start.id,
      outcome: "response_recorded",
      failureKind: null,
      statusCode: null,
      responseSha256: canonicalSha256(t.response),
    });
    expect(JSON.stringify(t.finish.mock.calls)).not.toContain(
      "private fixture body",
    );
  });
  it("never invokes on failed or replayed intent persistence", async () => {
    const t = fixture();
    t.begin.mockRejectedValue(new Error("Intent exists"));
    await expect(t.run()).rejects.toMatchObject({
      code: "social_publication_checkpoint_unavailable",
      outcomeUnknown: true,
    });
    expect(t.invoke).not.toHaveBeenCalled();
    expect(t.finish).not.toHaveBeenCalled();
    expect(t.errorLog).toHaveBeenCalled();
  });
  it.each(identityDrifts)(
    "refuses returned intent with mismatched %s",
    async (key, value) => {
      const t = fixture();
      t.begin.mockResolvedValue(
        MastodonDispatchStartedSchema.parse({ ...t.start, [key]: value }),
      );
      await expect(t.run()).rejects.toMatchObject({
        code: "social_publication_checkpoint_unavailable",
      });
      expect(t.invoke).not.toHaveBeenCalled();
    },
  );
  it.each(identityDrifts)(
    "refuses returned result with mismatched %s without replay",
    async (key, value) => {
      const t = fixture();
      t.finish.mockImplementation(async (input) =>
        MastodonDispatchResultSchema.parse({
          ...t.start,
          ...input,
          id: randomUUID(),
          phase: "provider_result",
          [key]: value,
        }),
      );
      await expect(t.run()).rejects.toMatchObject({
        code: "social_publication_checkpoint_unavailable",
        outcomeUnknown: true,
      });
      expect(t.invoke).toHaveBeenCalledTimes(1);
    },
  );
  it("records abort before invocation as not sent", async () => {
    const t = fixture();
    t.controller.abort();
    await expect(t.run()).rejects.toMatchObject({
      code: "social_publication_admission_aborted",
    });
    expect(t.invoke).not.toHaveBeenCalled();
    expect(t.finish.mock.calls[0]![0]).toMatchObject({
      outcome: "not_sent",
      failureKind: "aborted",
    });
  });
  it("requires a claim before persistence or invocation", async () => {
    const t = fixture();
    await expect(
      t.run(
        Object.fromEntries(
          Object.entries(t.context).filter(([key]) => key !== "executionClaim"),
        ) as typeof t.context,
      ),
    ).rejects.toMatchObject({
      code: "social_publication_checkpoint_unavailable",
    });
    expect(t.begin).not.toHaveBeenCalled();
    expect(t.invoke).not.toHaveBeenCalled();
  });
  it.each([
    ["rate_limit", 429, "definite_rejection"],
    ["authorization_scope", 403, "definite_rejection"],
    ["dns", null, "not_sent"],
    ["unreachable", null, "not_sent"],
    ["network", null, "uncertain"],
    ["integrity", 200, "uncertain"],
  ] as const)(
    "records %s safely and preserves the original typed error",
    async (kind, status, outcome) => {
      const t = fixture();
      const error = new MastodonError(
        "private provider message",
        kind,
        false,
        status,
      );
      t.invoke.mockRejectedValue(error);
      await expect(t.run()).rejects.toBe(error);
      expect(t.finish.mock.calls[0]![0]).toMatchObject({
        outcome,
        failureKind: kind,
        statusCode: status,
        responseSha256: null,
      });
      expect(JSON.stringify(t.finish.mock.calls)).not.toContain(
        "private provider message",
      );
      expect(t.invoke).toHaveBeenCalledTimes(1);
    },
  );
  it("sanitizes untyped errors into uncertain outcomes, never retry permission", async () => {
    const t = fixture();
    t.invoke.mockRejectedValue(new Error("private provider message"));
    await expect(t.run()).rejects.toMatchObject({
      message: "Provider outcome uncertain",
      code: "social_publication_outcome_unknown",
    });
    expect(t.finish.mock.calls[0]![0]).toMatchObject({
      outcome: "uncertain",
      failureKind: "unknown",
    });
  });
  it("retains observed response digest in diagnostics when result persistence fails, without replay", async () => {
    const t = fixture();
    t.finish.mockRejectedValue(new Error("database unavailable"));
    await expect(t.run()).rejects.toMatchObject({
      code: "social_publication_checkpoint_unavailable",
    });
    expect(t.invoke).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(t.errorLog.mock.calls)).toContain(
      canonicalSha256(t.response),
    );
    expect(JSON.stringify(t.errorLog.mock.calls)).not.toContain(
      "private fixture body",
    );
  });
  it("refuses a returned result with conflicting digest", async () => {
    const t = fixture();
    t.finish.mockImplementation(async (input) =>
      MastodonDispatchResultSchema.parse({
        ...t.start,
        ...input,
        id: randomUUID(),
        phase: "provider_result",
        responseSha256: "f".repeat(64),
      }),
    );
    await expect(t.run()).rejects.toMatchObject({
      code: "social_publication_checkpoint_unavailable",
    });
    expect(t.invoke).toHaveBeenCalledTimes(1);
  });
});
