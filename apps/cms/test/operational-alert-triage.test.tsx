/// <reference lib="dom" />
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { OperatorOperationalAlerts } from "../src/components/OperatorOperationalAlerts.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const applicationId = "91919191-9191-4919-8919-919191919191";
const alertId = "92929292-9292-4929-8929-929292929292";
const failedRunId = "93939393-9393-4939-8939-939393939393";
const recoveryId = "94949494-9494-4949-8949-949494949494";
const otherRecoveryId = "97979797-9797-4979-8979-979797979797";
const receiptId = "95959595-9595-4959-8959-959595959595";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const timestamp = "2026-11-02T11:00:00.000Z";
const alert = {
  id: alertId,
  fingerprint: "permanent-failure:test",
  kind: "agent_run.permanent_failure",
  severity: "error",
  status: "open",
  message: "Run failed",
  companyId,
  applicationId,
  runId: failedRunId,
  occurrenceCount: 3,
  firstSeenAt: "2026-11-01T09:00:00.000Z",
  lastSeenAt: "2026-11-02T09:00:00.000Z",
  resolvedAt: null,
};
const readResult = {
  alerts: [
    alert,
    {
      ...alert,
      id: "96969696-9696-4969-8969-969696969696",
      kind: "policy.rejected",
    },
  ],
  candidates: [
    {
      alertId,
      occurrenceCount: 3,
      recoveries: [
        {
          id: recoveryId,
          role: "researcher",
          capability: "research",
          completedAt: timestamp,
        },
        {
          id: otherRecoveryId,
          role: "researcher",
          capability: "research",
          completedAt: timestamp,
        },
      ],
    },
  ],
  history: [
    {
      id: receiptId,
      occurredAt: timestamp,
      metadata: {
        applicationId,
        companyId,
        alertId,
        originalRunId: failedRunId,
        recoveryRunId: recoveryId,
        actorId: "payload-user:7",
        reason: "Earlier recovery",
        occurrenceCount: 2,
      },
    },
  ],
};

function setValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element),
    "value",
  )?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function submit(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
}

describe("OperatorOperationalAlerts", () => {
  afterEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("keeps resolved alert cards collapsed by default and toggles history without a mutation", async () => {
    const resolvedAlerts = Array.from({ length: 64 }, (_, index) => ({
      ...alert,
      id: `a${String(index).padStart(7, "0")}-0000-4000-8000-000000000000`,
      status: "resolved" as const,
      resolvedAt: timestamp,
    }));
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      Response.json({
        result: {
          alerts: resolvedAlerts,
          candidates: [],
          history: readResult.history,
        },
      }),
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<OperatorOperationalAlerts applicationId={applicationId} />);
    });
    expect(host.textContent).toContain("0 open alerts · 64 resolved alerts");
    expect(host.textContent).toContain(
      "No open operational alerts for this application.",
    );
    expect(host.querySelectorAll("#operational-alert-list li")).toHaveLength(0);
    expect(host.querySelector(`a[href*="${failedRunId}"]`)).not.toBeNull();
    expect(host.querySelector(`a[href*="${recoveryId}"]`)).not.toBeNull();

    const toggle = host.querySelector<HTMLButtonElement>(
      "button[aria-controls='operational-alert-list']",
    )!;
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll("#operational-alert-list li")).toHaveLength(
      64,
    );
    expect(vi.mocked(submitLanternCommand)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(submitLanternCommand).mock.calls[0]![0].type).toBe(
      "operational_alert.triage.read",
    );
    await act(async () => root.unmount());
  });

  it("shows history, freezes the full intent after an unknown result, and retries malformed success unchanged", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(Response.json({ result: readResult }))
      .mockResolvedValueOnce(
        Response.json({ message: "temporary" }, { status: 503 }),
      )
      .mockResolvedValueOnce(Response.json({ result: { receiptId: "bad" } }))
      .mockResolvedValueOnce(
        Response.json({
          result: { receiptId, resolvedAt: timestamp, replayed: false },
        }),
      )
      .mockResolvedValueOnce(Response.json({ result: readResult }));
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<OperatorOperationalAlerts applicationId={applicationId} />);
    });
    expect(host.textContent).toContain("policy.rejected");
    expect(host.textContent).toContain("inspect only");
    expect(host.textContent).toContain("Earlier recovery");
    expect(host.querySelector(`a[href*="${failedRunId}"]`)).not.toBeNull();

    const select = host.querySelector("select")!;
    const reason = host.querySelector("textarea")!;
    const form = host.querySelector("form")!;
    await act(async () => {
      setValue(select, recoveryId);
      setValue(reason, "Verified recovery");
    });
    await submit(form);
    const first = vi.mocked(submitLanternCommand).mock.calls[1]![0];
    expect(first.type).toBe("operational_alert.recovery.resolve");
    expect(select.disabled).toBe(true);
    expect(reason.disabled).toBe(true);
    await act(async () => {
      setValue(select, otherRecoveryId);
      setValue(reason, "Changed after unknown");
    });
    expect(select.disabled).toBe(true);
    expect(reason.disabled).toBe(true);
    await submit(form);
    const afterMalformed = vi.mocked(submitLanternCommand).mock.calls[2]![0];
    expect(afterMalformed).toEqual(first);
    expect(host.textContent).toContain("unrecognized success response");
    await act(async () => {
      setValue(select, otherRecoveryId);
      setValue(reason, "Changed after malformed success");
    });
    expect(select.disabled).toBe(true);
    expect(reason.disabled).toBe(true);
    await submit(form);
    const retry = vi.mocked(submitLanternCommand).mock.calls[3]![0];
    expect(retry).toEqual(first);
    if (retry.type !== "operational_alert.recovery.resolve") {
      throw new Error("Expected recovery command");
    }
    expect(retry.input).toMatchObject({
      alertId,
      occurrenceCount: 3,
      recoveryRunId: recoveryId,
      reason: "Verified recovery",
    });
    await act(async () => root.unmount());
  });
});
