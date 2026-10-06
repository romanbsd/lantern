// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperatorBilledToolRecovery } from "../src/components/OperatorBilledToolRecovery.js";

const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const applicationId = "11111111-1111-4111-8111-111111111111";
const callId = "abcdefab-2222-4222-8222-222222222222";
const reservationId = "33333333-3333-4333-8333-333333333333";
const requestId = "44444444-4444-4444-8444-444444444444";
const preview = {
  applicationId,
  billedToolCallId: callId,
  reservationId,
  callState: "authorized",
  estimatedCostMicros: "600",
  eligible: true,
  reasons: [],
  snapshotSha256: "a".repeat(64),
  dispatchPermissionGranted: false,
};
let container: HTMLDivElement;
let root: Root;
function button(text: string) {
  const found = [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === text,
  );
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}
async function submit(text: string) {
  await act(async () =>
    button(text)
      .closest("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
async function review() {
  const input =
    container.querySelector<HTMLInputElement>("input[name=callId]")!;
  input.value = callId.toUpperCase();
  await submit("Preview unused reservation");
}
function fillReason() {
  container.querySelector<HTMLInputElement>("input[name=reason]")!.value =
    "Parent session ended";
  container.querySelector<HTMLInputElement>("input[name=confirmed]")!.checked =
    true;
}
function receipt(patch: Record<string, unknown> = {}) {
  return Response.json({
    result: {
      applicationId,
      billedToolCallId: callId,
      reservationId,
      requestId,
      actorId: "operator",
      reason: "Parent session ended",
      releasedEstimateMicros: "600",
      snapshotSha256: preview.snapshotSha256,
      releasedAt: "2026-10-06T00:00:00.000Z",
      callState: "released",
      reservationStatus: "released",
      dispatchPermissionGranted: false,
      ...patch,
    },
  });
}
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => requestId });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(<OperatorBilledToolRecovery applicationId={applicationId} />),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("operator unused reservation recovery", () => {
  it("prefills a selected queued call without requesting preview or release automatically", async () => {
    await act(async () =>
      root.render(
        <OperatorBilledToolRecovery
          applicationId={applicationId}
          initialCallId={callId}
        />,
      ),
    );
    expect(
      container.querySelector<HTMLInputElement>("input[name=callId]")?.value,
    ).toBe(callId);
    expect(submitLanternCommand).not.toHaveBeenCalled();
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ result: preview }),
    );
    await submit("Preview unused reservation");
    expect(submitLanternCommand.mock.calls[0]?.[0]).toEqual({
      type: "billed_tool.recovery.preview",
      applicationId,
      input: { billedToolCallId: callId },
    });
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
  });
  it("follows idle selection changes and invalidates the old preview without dispatch", async () => {
    await act(async () =>
      root.render(
        <OperatorBilledToolRecovery
          applicationId={applicationId}
          initialCallId={callId}
        />,
      ),
    );
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ result: preview }),
    );
    await submit("Preview unused reservation");
    expect(container.textContent).toContain(
      "Confirm unused reservation release",
    );
    await act(async () =>
      root.render(
        <OperatorBilledToolRecovery
          applicationId={applicationId}
          initialCallId={reservationId}
        />,
      ),
    );
    expect(
      container.querySelector<HTMLInputElement>("input[name=callId]")?.value,
    ).toBe(reservationId);
    expect(container.textContent).not.toContain(
      "Confirm unused reservation release",
    );
    await act(async () =>
      root.render(<OperatorBilledToolRecovery applicationId={applicationId} />),
    );
    expect(
      container.querySelector<HTMLInputElement>("input[name=callId]")?.value,
    ).toBe("");
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
  });
  it("preserves an ambiguous saved request when navigation selects another call", async () => {
    await act(async () =>
      root.render(
        <OperatorBilledToolRecovery
          applicationId={applicationId}
          initialCallId={callId}
        />,
      ),
    );
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ result: preview }),
    );
    await submit("Preview unused reservation");
    fillReason();
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({}, { status: 408 }),
    );
    await submit("Confirm unused reservation release");
    const saved = submitLanternCommand.mock.calls[1]?.[0];
    await act(async () =>
      root.render(
        <OperatorBilledToolRecovery
          applicationId={applicationId}
          initialCallId={reservationId}
        />,
      ),
    );
    expect(
      container.querySelector<HTMLInputElement>("input[name=callId]")?.value,
    ).toBe(callId);
    expect(button("Preview unused reservation").disabled).toBe(true);
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({}, { status: 408 }),
    );
    await act(async () => button("Retry saved recovery request").click());
    expect(submitLanternCommand.mock.calls[2]?.[0]).toEqual(saved);
  });
  it("previews without mutation, requires explicit confirmation, and refreshes only after a correlated receipt", async () => {
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ result: preview }),
    );
    await review();
    expect(submitLanternCommand.mock.calls[0]?.[0]).toEqual({
      type: "billed_tool.recovery.preview",
      applicationId,
      input: { billedToolCallId: callId },
    });
    await submit("Confirm unused reservation release");
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    fillReason();
    submitLanternCommand.mockResolvedValueOnce(receipt());
    await submit("Confirm unused reservation release");
    expect(submitLanternCommand.mock.calls[1]?.[0]).toEqual({
      type: "billed_tool.recovery.release",
      applicationId,
      input: {
        billedToolCallId: callId,
        requestId,
        expectedSnapshotSha256: preview.snapshotSha256,
        reason: "Parent session ended",
        confirmed: true,
      },
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Verified recovery receipt");
  });
  it("retains exact request after ambiguous responses, blocks duplicate submits, and rejects mismatched receipts", async () => {
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ result: preview }),
    );
    await review();
    fillReason();
    let resolve!: (value: Response) => void;
    submitLanternCommand.mockReturnValueOnce(
      new Promise<Response>((done) => {
        resolve = done;
      }),
    );
    await submit("Confirm unused reservation release");
    const saved = submitLanternCommand.mock.calls[1]?.[0];
    await submit("Confirm unused reservation release");
    expect(submitLanternCommand).toHaveBeenCalledTimes(2);
    await act(async () => resolve(Response.json({}, { status: 408 })));
    expect(button("Preview unused reservation").disabled).toBe(true);
    submitLanternCommand.mockResolvedValueOnce(
      receipt({ reservationId: requestId }),
    );
    await act(async () => button("Retry saved recovery request").click());
    expect(refresh).not.toHaveBeenCalled();
    expect(submitLanternCommand.mock.calls[2]?.[0]).toEqual(saved);
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({}, { status: 401 }),
    );
    await act(async () => button("Retry saved recovery request").click());
    expect(button("Preview unused reservation").disabled).toBe(true);
    submitLanternCommand.mockResolvedValueOnce(receipt());
    await act(async () => button("Retry saved recovery request").click());
    expect(submitLanternCommand.mock.calls[4]?.[0]).toEqual(saved);
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("does not offer release for ambiguous calls or trust another application's preview", async () => {
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({
        result: {
          ...preview,
          callState: "ambiguous",
          eligible: false,
          snapshotSha256: null,
          reasons: ["call_not_authorized"],
        },
      }),
    );
    await review();
    expect(container.textContent).toContain("Recovery refused");
    expect(container.textContent).not.toContain(
      "Confirm unused reservation release",
    );
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ result: { ...preview, applicationId: requestId } }),
    );
    await review();
    expect(container.textContent).toContain("No release was requested");
  });
  it("re-previews a deterministic initial refusal rather than automatically replaying a stale mutation", async () => {
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ result: preview }),
    );
    await review();
    fillReason();
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({}, { status: 409 }),
    );
    await submit("Confirm unused reservation release");
    expect(container.textContent).toContain("Preview current state again");
    expect(button("Preview unused reservation").disabled).toBe(false);
  });
});
