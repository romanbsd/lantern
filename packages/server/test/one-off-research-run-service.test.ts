import { describe, expect, it, vi } from "vitest";
import type { Run } from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  OperatorApplicationSchema,
  PayloadOperatorCommandSchema,
} from "@lantern/contracts";
import type { AuditRecorder } from "@lantern/observability";
import {
  OneOffResearchRunService,
  OneOffResearchRunStateError,
} from "../src/one-off-research-run-service.js";
import type { RunControl } from "../src/routes/runs.js";

const applicationId = "22222222-2222-4222-8222-222222222222";
const otherApplicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const requestId = "33333333-3333-4333-8333-333333333333";
const input = {
  objective: "Identify evidence-backed US market opportunities for this app.",
};

function fixture(
  options: { status?: "draft" | "active"; modelEnabled?: boolean } = {},
) {
  const application = OperatorApplicationSchema.parse({
    id: applicationId,
    slug: "mycologist",
    name: "Mycologist",
    status: options.status ?? "active",
    defaultMonthlyBudgetMicros: "20000000",
    timezone: "UTC",
    createdAt: "2026-10-26T00:00:00.000Z",
    updatedAt: "2026-10-26T00:00:00.000Z",
    controls: {
      externalActionsEnabled: false,
      modelActionsEnabled: options.modelEnabled ?? true,
      publishingEnabled: false,
    },
    configuration: ApplicationConfigurationSchema.parse({
      productSummary: "Legal gourmet mushroom growing app.",
    }),
  });
  const admitted = new Map<string, Run>();
  const create = vi.fn(async (request: Parameters<RunControl["create"]>[0]) => {
    const key = `${request.applicationId}:${request.idempotencyKey}`;
    const existing = admitted.get(key);
    if (existing) return existing;
    const run = {
      id: "55555555-5555-4555-8555-555555555555",
      applicationId: request.applicationId,
      status: "queued",
    } as Run;
    admitted.set(key, run);
    return run;
  });
  const audit = vi.fn(async () => {}) as unknown as AuditRecorder;
  const service = new OneOffResearchRunService(
    {
      list: async () => [application],
      companyId: async (id) => (id === applicationId ? companyId : null),
    },
    { create } as unknown as RunControl,
    audit,
  );
  return { service, create, audit };
}

describe("one-off researcher command", () => {
  it("accepts only the narrow typed command and queues a scoped worker run", async () => {
    PayloadOperatorCommandSchema.parse({
      type: "research.run_once",
      applicationId,
      requestId,
      input,
    });
    const { service, create, audit } = fixture();
    const run = await service.queue(
      applicationId,
      input,
      requestId,
      "operator-1",
    );
    expect(run.status).toBe("queued");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId,
        applicationId,
        role: "researcher",
        capability: "marketing.research",
        recipient: "worker",
        idempotencyKey: `research:once:${requestId}`,
        requestedBy: { kind: "human", id: "operator-1" },
        input: {
          objective: input.objective,
        },
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "research.run_once_requested",
        applicationId,
        runId: run.id,
      }),
    );
    expect(() =>
      PayloadOperatorCommandSchema.parse({
        type: "research.run_once",
        applicationId,
        requestId,
        input: { ...input, capability: "social.publish" },
      }),
    ).toThrow();
  });

  it("returns the same logical run when the exact request is replayed", async () => {
    const { service, create } = fixture();
    const first = await service.queue(
      applicationId,
      input,
      requestId,
      "operator-1",
    );
    const replay = await service.queue(
      applicationId,
      input,
      requestId,
      "operator-1",
    );
    expect(replay.id).toBe(first.id);
    expect(
      create.mock.calls.map(([request]) => request.idempotencyKey),
    ).toEqual([`research:once:${requestId}`, `research:once:${requestId}`]);
  });

  it("refuses another application, draft status, disabled models and invalid objectives", async () => {
    const active = fixture();
    await expect(
      active.service.queue(otherApplicationId, input, requestId, "operator-1"),
    ).rejects.toThrow("not found");
    await expect(
      active.service.queue(
        applicationId,
        { ...input, objective: "short" },
        requestId,
        "operator-1",
      ),
    ).rejects.toThrow();
    const draft = fixture({ status: "draft" });
    await expect(
      draft.service.queue(applicationId, input, requestId, "operator-1"),
    ).rejects.toBeInstanceOf(OneOffResearchRunStateError);
    const disabled = fixture({ modelEnabled: false });
    await expect(
      disabled.service.queue(applicationId, input, requestId, "operator-1"),
    ).rejects.toBeInstanceOf(OneOffResearchRunStateError);
    expect(active.create).not.toHaveBeenCalled();
    expect(draft.create).not.toHaveBeenCalled();
    expect(disabled.create).not.toHaveBeenCalled();
  });

  it("does not audit a queue that failed before admission", async () => {
    const { service, create, audit } = fixture();
    create.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(
      service.queue(applicationId, input, requestId, "operator-1"),
    ).rejects.toThrow("queue unavailable");
    expect(audit).not.toHaveBeenCalled();
  });
});
