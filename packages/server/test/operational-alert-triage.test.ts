import { ApplicationIdSchema } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import { OperationalAlertTriageService } from "../src/operational-alert-triage-service.js";
import { OperatorCommandService } from "../src/operator-command-service.js";
import { testOperatorServices } from "./helpers/command-services.js";

const ids = {
  application: ApplicationIdSchema.parse(
    "91919191-9191-4919-8919-919191919191",
  ),
  company: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  alert: "92929292-9292-4929-8929-929292929292",
  failed: "93939393-9393-4939-8939-939393939393",
  recovery: "94949494-9494-4949-8949-949494949494",
  receipt: "95959595-9595-4959-8959-959595959595",
  request: "96969696-9696-4969-8969-969696969696",
};
const seen = new Date("2026-11-02T09:00:00.000Z");
const alert = (overrides: Record<string, unknown> = {}) => ({
  id: ids.alert,
  fingerprint: "fingerprint:test",
  kind: "agent_run.permanent_failure",
  severity: "error",
  status: "open",
  message: "Run failed",
  companyId: ids.company,
  applicationId: ids.application,
  runId: ids.failed,
  occurrenceCount: 2,
  firstSeenAt: seen,
  lastSeenAt: seen,
  resolvedAt: null,
  ...overrides,
});
const logger = () => ({ info: vi.fn() });
const input = {
  alertId: ids.alert,
  occurrenceCount: 2,
  recoveryRunId: ids.recovery,
  requestId: ids.request,
  reason: "Verified recovery",
};

describe("OperationalAlertTriageService", () => {
  it("offers candidates only for open permanent run failure alerts and includes durable receipt history", async () => {
    const store = {
      list: vi
        .fn()
        .mockResolvedValue([
          alert(),
          alert({ id: ids.failed, kind: "policy.rejected" }),
          alert({ id: ids.recovery, status: "resolved" }),
        ]),
      candidates: vi.fn().mockResolvedValue([
        {
          id: ids.recovery,
          role: "researcher",
          capability: "research",
          completedAt: seen,
        },
      ]),
      history: vi.fn().mockResolvedValue([
        {
          id: ids.receipt,
          occurredAt: seen,
          metadata: {
            applicationId: ids.application,
            companyId: ids.company,
            alertId: ids.alert,
            originalRunId: ids.failed,
            recoveryRunId: ids.recovery,
            actorId: "payload-user:7",
            reason: "Verified recovery",
            occurrenceCount: 1,
          },
        },
      ]),
      resolve: vi.fn(),
    };
    const result = await new OperationalAlertTriageService(
      store as never,
      logger() as never,
    ).read(ids.application);
    expect(store.candidates).toHaveBeenCalledTimes(1);
    expect(store.candidates).toHaveBeenCalledWith(
      ids.application,
      ids.alert,
      2,
    );
    expect(result.history).toHaveLength(1);
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates[1]?.recoveries).toEqual([]);
    expect(result.candidates[2]?.recoveries).toEqual([]);
    expect(result.alerts[0]?.lastSeenAt).toBe(seen.toISOString());
  });

  it("logs a newly committed resolve with scoped actor and receipt", async () => {
    const log = logger();
    const store = {
      list: vi.fn(),
      candidates: vi.fn(),
      history: vi.fn(),
      resolve: vi.fn().mockResolvedValue({
        receiptId: ids.receipt,
        resolvedAt: seen,
        replayed: false,
      }),
    };
    const service = new OperationalAlertTriageService(
      store as never,
      log as never,
    );
    await expect(
      service.resolve(ids.application, input, "payload-user:7"),
    ).resolves.toMatchObject({ receiptId: ids.receipt, replayed: false });
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "operational_alert.recovery_resolved",
        applicationId: ids.application,
        actor: { kind: "human", id: "payload-user:7" },
        receiptId: ids.receipt,
      }),
      "Operational alert recovery resolved",
    );
  });

  it("routes read and resolve commands through the operator command service", async () => {
    const service = {
      read: vi
        .fn()
        .mockResolvedValue({ alerts: [], candidates: [], history: [] }),
      resolve: vi.fn().mockResolvedValue({
        receiptId: ids.receipt,
        resolvedAt: seen.toISOString(),
        replayed: false,
      }),
    };
    const services = testOperatorServices();
    services.operationalAlerts = service as never;
    const commands = new OperatorCommandService(services);
    await commands.execute(
      {
        type: "operational_alert.triage.read",
        applicationId: ids.application,
        input: {},
      },
      "payload-user:1",
    );
    await commands.execute(
      {
        type: "operational_alert.recovery.resolve",
        applicationId: ids.application,
        input,
      },
      "payload-user:1",
    );
    expect(service.read).toHaveBeenCalledWith(ids.application);
    expect(service.resolve).toHaveBeenCalledWith(
      ids.application,
      input,
      "payload-user:1",
    );
  });
});
