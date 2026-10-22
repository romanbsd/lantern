import { describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import type {
  AccountResearchActivity,
  AccountResearchRun,
} from "@lantern/contracts";
import { AccountResearchNotFoundError } from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import type { LanternAuth } from "../src/auth.js";
import {
  AccountRunService,
  AccountResearchInputError,
  AccountResearchUnavailableError,
  type AccountRunStore,
  type AccountResearchTransport,
} from "../src/account-run-service.js";
import { createAccountRunsRouter } from "../src/routes/account-runs.js";

const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const runId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const requestId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const run: AccountResearchRun = {
  id: runId,
  applicationId,
  status: "completed",
  objective: "Find market gaps",
  summary: "No external publication performed",
  summaryTruncated: false,
  createdAt: "2026-10-22T00:00:00Z",
  startedAt: null,
  completedAt: "2026-10-22T00:01:00Z",
};
const activity: AccountResearchActivity = {
  schemaVersion: "1.0.0",
  applicationId,
  readiness: { allowed: true, reason: "ready" },
  spending: {
    period: "2026-10",
    controlRevision: requestId,
    monthlyLimitMicros: "100",
    committedMicros: "40",
    remainingMicros: "60",
  },
  runs: [run],
  hasMore: false,
};
function harness(connected = true) {
  const store = {
    getActivity: vi
      .fn<AccountRunStore["getActivity"]>()
      .mockResolvedValue(activity),
    get: vi.fn<AccountRunStore["get"]>().mockResolvedValue(run),
    queueResearch: vi
      .fn<AccountRunStore["queueResearch"]>()
      .mockResolvedValue({ run, replayed: true }),
    cancel: vi
      .fn<AccountRunStore["cancel"]>()
      .mockResolvedValue({ run, changed: false, queueJobId: runId }),
  };
  const transport = {
    enqueue: vi
      .fn<AccountResearchTransport["enqueue"]>()
      .mockResolvedValue(runId),
    cancel: vi
      .fn<AccountResearchTransport["cancel"]>()
      .mockResolvedValue(undefined),
  };
  type LogCall = (fields: Record<string, unknown>, message: string) => void;
  const log = {
    info: vi.fn<LogCall>(),
    warn: vi.fn<LogCall>(),
    error: vi.fn<LogCall>(),
  };
  const logger = log as unknown as LanternLogger;
  return {
    store,
    transport,
    log,
    logger,
    service: new AccountRunService(
      store,
      logger,
      connected ? transport : undefined,
    ),
  };
}

describe("private account research service", () => {
  it("keeps private reads available without a queue and never mutates the stored readiness", async () => {
    const h = harness(false);
    expect(
      await h.service.getActivity("provider|opaque-owner", applicationId),
    ).toMatchObject({
      readiness: { allowed: false, reason: "queue_unavailable" },
      spending: activity.spending,
    });
    expect(activity.readiness).toEqual({ allowed: true, reason: "ready" });
    expect(h.store.getActivity).toHaveBeenCalledExactlyOnceWith(
      "provider|opaque-owner",
      applicationId,
    );
    await expect(
      h.service.queueResearch("owner", applicationId, {
        requestId,
        objective: "Research",
      }),
    ).rejects.toBeInstanceOf(AccountResearchUnavailableError);
    expect(h.store.queueResearch).not.toHaveBeenCalled();
  });

  it("retains bounded request identity and derives scope only from the authenticated owner", async () => {
    const h = harness();
    const body = { requestId, objective: " Find market gaps " };
    await h.service.queueResearch("provider|opaque-owner", applicationId, body);
    await h.service.queueResearch("provider|opaque-owner", applicationId, body);
    const [first, second] = h.store.queueResearch.mock.calls.map(
      ([value]) =>
        value as {
          userId: string;
          applicationId: string;
          idempotencyKey: string;
          create: unknown;
        },
    );
    expect(first).toMatchObject({
      userId: "provider|opaque-owner",
      applicationId,
    });
    expect(first?.idempotencyKey).toMatch(/^account-research:[a-f0-9]{64}$/);
    expect(second?.idempotencyKey).toBe(first?.idempotencyKey);
    expect(typeof first?.create).toBe("function");
    await h.service.queueResearch("another-owner", applicationId, body);
    expect(h.store.queueResearch.mock.calls[2]?.[0].idempotencyKey).not.toBe(
      first?.idempotencyKey,
    );
  });

  it("rejects scope, command and secret injection without storing or logging content", async () => {
    const h = harness();
    await expect(
      h.service.queueResearch("owner", applicationId, {
        requestId,
        objective: "Research",
        companyId: requestId,
        role: "director",
        apiKey: "must-not-log",
      }),
    ).rejects.toBeInstanceOf(AccountResearchInputError);
    await expect(
      h.service.getActivity("owner", applicationId, { companyId: requestId }),
    ).rejects.toBeInstanceOf(AccountResearchInputError);
    await expect(
      h.service.getRun("owner", applicationId, undefined),
    ).rejects.toBeInstanceOf(AccountResearchInputError);
    await expect(
      h.service.cancel("owner", applicationId, runId, { resume: true }),
    ).rejects.toBeInstanceOf(AccountResearchInputError);
    expect(h.store.queueResearch).not.toHaveBeenCalled();
    expect(h.store.getActivity).not.toHaveBeenCalled();
    expect(h.store.get).not.toHaveBeenCalled();
    expect(h.store.cancel).not.toHaveBeenCalled();
    expect(JSON.stringify(h.log.warn.mock.calls)).not.toContain("must-not-log");
  });

  it("preserves terminal successful output and never cancels its queue job", async () => {
    const h = harness();
    expect(await h.service.cancel("owner", applicationId, runId, {})).toEqual({
      run,
    });
    expect(h.store.cancel).toHaveBeenCalledExactlyOnceWith(
      "owner",
      applicationId,
      runId,
    );
    expect(h.transport.cancel).not.toHaveBeenCalled();
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it("logs queue and replay only after committed success without objective content", async () => {
    const h = harness();
    const body = { requestId, objective: "private objective not for logs" };
    h.store.queueResearch.mockImplementationOnce(async () => {
      expect(h.log.info).not.toHaveBeenCalled();
      return { run, replayed: false };
    });
    await h.service.queueResearch("owner", applicationId, body);
    await h.service.queueResearch("owner", applicationId, body);
    expect(h.log.info.mock.calls.map(([fields]) => fields)).toEqual([
      {
        eventType: "account.research_queued",
        applicationId,
        runId,
        actor: { kind: "human", id: "owner" },
        replayed: false,
      },
      {
        eventType: "account.research_replayed",
        applicationId,
        runId,
        actor: { kind: "human", id: "owner" },
        replayed: true,
      },
    ]);
    expect(JSON.stringify(h.log.info.mock.calls)).not.toContain(body.objective);
    h.store.queueResearch.mockRejectedValueOnce(
      new Error("audit transaction failed"),
    );
    await expect(
      h.service.queueResearch("owner", applicationId, body),
    ).rejects.toThrow("audit transaction failed");
    expect(h.log.info).toHaveBeenCalledTimes(2);
  });

  it("reports durable cancellation on cleanup failure and can safely retry cleanup", async () => {
    const h = harness();
    h.store.cancel.mockResolvedValue({
      run: { ...run, status: "cancelled" },
      queueJobId: runId,
      changed: true,
    });
    h.transport.cancel.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(
      h.service.cancel("owner", applicationId, runId, {}),
    ).rejects.toMatchObject({
      name: "AccountResearchUnavailableError",
      cancellationRecorded: true,
    });
    expect(h.store.cancel).toHaveBeenCalledOnce();
    expect(h.transport.cancel).toHaveBeenCalledExactlyOnceWith(runId);
    h.store.cancel.mockResolvedValue({
      run: { ...run, status: "cancelled" },
      queueJobId: runId,
      changed: false,
    });
    await expect(
      h.service.cancel("owner", applicationId, runId, {}),
    ).resolves.toMatchObject({ run: { status: "cancelled" } });
    expect(h.transport.cancel).toHaveBeenCalledTimes(2);
    expect(h.log.warn).toHaveBeenCalled();
    const cancellations = h.log.warn.mock.calls.filter(
      ([fields]) => fields.eventType === "account.research_cancelled",
    );
    expect(cancellations).toHaveLength(1);
    expect(cancellations[0]?.[0]).toEqual({
      eventType: "account.research_cancelled",
      applicationId,
      runId,
      actor: { kind: "human", id: "owner" },
    });
    expect(h.log.warn.mock.invocationCallOrder[0]).toBeLessThan(
      h.transport.cancel.mock.invocationCallOrder[0]!,
    );
  });

  it("logs scoped refusals separately from unexpected persistence failures", async () => {
    const h = harness();
    h.store.get.mockRejectedValueOnce(new AccountResearchNotFoundError());
    await expect(
      h.service.getRun("owner", applicationId, runId),
    ).rejects.toBeInstanceOf(AccountResearchNotFoundError);
    expect(h.log.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        runId,
        actor: { kind: "human", id: "owner" },
      }),
      expect.any(String),
    );
    h.store.get.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(
      h.service.getRun("owner", applicationId, runId),
    ).rejects.toThrow("database unavailable");
    expect(h.log.error).toHaveBeenCalledOnce();
  });
});

describe("private research HTTP relay", () => {
  function router(authenticated: boolean) {
    const h = harness();
    const auth = {
      options: { emailAndPassword: { requireEmailVerification: false } },
      api: {
        getSession: vi.fn().mockResolvedValue(
          authenticated
            ? {
                session: { id: "session", userId: "real-owner" },
                user: {
                  id: "real-owner",
                  email: "private@example.invalid",
                  name: "Owner",
                },
              }
            : null,
        ),
      },
    } as unknown as LanternAuth;
    const app = express();
    app.use(express.json());
    app.use(
      "/api/account/applications",
      createAccountRunsRouter({
        auth,
        service: h.service,
        trustedOrigins: ["https://account.test"],
        logger: h.logger,
      }),
    );
    return { ...h, app };
  }
  it("uses the authenticated user, never forged account headers", async () => {
    const h = router(true);
    await request(h.app)
      .get(`/api/account/applications/${applicationId}/activity`)
      .set("x-user-id", "foreign-owner")
      .expect(200);
    expect(h.store.getActivity).toHaveBeenCalledExactlyOnceWith(
      "real-owner",
      applicationId,
    );
  });
  it("refuses missing sessions, untrusted origins and extra command fields before effects", async () => {
    const unauthenticated = router(false);
    await request(unauthenticated.app)
      .get(`/api/account/applications/${applicationId}/activity`)
      .expect(401);
    expect(unauthenticated.store.getActivity).not.toHaveBeenCalled();
    const h = router(true);
    await request(h.app)
      .post(`/api/account/applications/${applicationId}/research`)
      .send({ requestId, objective: "Research" })
      .expect(403);
    await request(h.app)
      .post(`/api/account/applications/${applicationId}/research`)
      .set("origin", "https://account.test")
      .send({ requestId, objective: "Research", role: "director" })
      .expect(400);
    expect(h.store.queueResearch).not.toHaveBeenCalled();
  });
});
