/// <reference lib="dom" />
// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  SupportProductSignalSchema,
} from "@lantern/contracts";
import { OperatorSupportSignals } from "../src/components/OperatorSupportSignals.js";

const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));

const appId = ApplicationIdSchema.parse("11111111-1111-4111-8111-111111111111");
const signal = SupportProductSignalSchema.parse({
  id: "22222222-2222-4222-8222-222222222222",
  applicationId: appId,
  signalKind: "bug",
  statement: "The settings page resets after saving",
  sourceEvidenceIds: ["33333333-3333-4333-8333-333333333333"],
  confidence: 0.9,
  extractor: { kind: "deterministic", id: "support-labeler", revision: "v1" },
  locale: "en",
  appVersion: "1.2.0",
  occurredAt: {
    start: "2026-10-18T10:00:00.000Z",
    end: "2026-10-18T10:00:00.000Z",
  },
  releaseId: null,
  releaseLinked: false,
  status: "proposed",
  version: 1,
  canonicalSha256: "a".repeat(64),
  supersedesSignalId: null,
  recallBlocked: false,
  createdAt: "2026-10-18T10:00:00.000Z",
  updatedAt: "2026-10-18T10:00:00.000Z",
});

let container: HTMLDivElement;
let root: Root;
function mount(records = [signal]) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <OperatorSupportSignals applicationId={appId} signals={records} />,
    ),
  );
}
function fillAndSubmit(reason = "Confirmed by operator") {
  const form = container.querySelector("form");
  if (!form) throw new Error("missing review form");
  const reasonInput = form.querySelector<HTMLTextAreaElement>(
    "textarea[name=reason]",
  )!;
  reasonInput.value = reason;
  act(() =>
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
}
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
});
beforeEach(() => {
  vi.resetAllMocks();
  let nextId = 1;
  vi.stubGlobal("crypto", {
    randomUUID: vi.fn(
      () => `44444444-4444-4444-8444-${String(nextId++).padStart(12, "0")}`,
    ),
  });
});

describe("support signal triage", () => {
  it("renders safe proposal fields and suppresses poisoned blocked and foreign records", () => {
    const blocked = SupportProductSignalSchema.parse({
      ...signal,
      id: "55555555-5555-4555-8555-555555555555",
      statement: "LEAK ME",
      recallBlocked: true,
    });
    const foreign = SupportProductSignalSchema.parse({
      ...signal,
      id: "66666666-6666-4666-8666-666666666666",
      applicationId: "77777777-7777-4777-8777-777777777777",
      statement: "FOREIGN LEAK",
    });
    mount([signal, blocked, foreign]);
    expect(container.textContent).toContain(
      "The settings page resets after saving",
    );
    expect(container.textContent).toContain("newest 200 records only");
    expect(container.textContent).toContain("Statement withheld by policy");
    expect(container.textContent).not.toContain("LEAK ME");
    expect(container.textContent).not.toContain("FOREIGN LEAK");
    expect(container.querySelectorAll("form")).toHaveLength(1);
  });

  it("refuses empty and privacy-sensitive disposition reasons before relay", () => {
    mount();
    fillAndSubmit("   ");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("valid reason");
    fillAndSubmit("Contact operator@example.com");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("valid reason");
  });

  it("keeps command identity for an ambiguous retry and rejects same-tick double submits", async () => {
    let release!: (value: Response) => void;
    submitLanternCommand.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    mount();
    const form = container.querySelector("form")!;
    const reason = form.querySelector("textarea")!;
    reason.value = "Confirmed by operator";
    act(() => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    const command = submitLanternCommand.mock.calls[0]![0];
    const key = submitLanternCommand.mock.calls[0]![1];
    await act(async () => {
      release(
        new Response(JSON.stringify({ result: { ok: true } }), { status: 503 }),
      );
    });
    expect(container.textContent).toContain("Retry this same intent");
    fillAndSubmit("Confirmed by operator");
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(command);
    expect(submitLanternCommand.mock.calls[1]![1]).toBe(key);
  });

  it("uses a fresh request identity when the operator changes the reason", async () => {
    submitLanternCommand.mockRejectedValue(new Error("uncertain"));
    mount();
    fillAndSubmit("First reason");
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(1),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Retry this same intent"),
    );
    const first = submitLanternCommand.mock.calls[0]![0];
    fillAndSubmit("Changed reason");
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(2),
    );
    const second = submitLanternCommand.mock.calls[1]![0];
    expect(second.input.reason).toBe("Changed reason");
    expect(second.input.requestId).not.toBe(first.input.requestId);
  });

  it("treats malformed and foreign-scope success bodies as ambiguous", async () => {
    submitLanternCommand
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              ...signal,
              status: "validated",
              version: 2,
              applicationId: "77777777-7777-4777-8777-777777777777",
            },
          }),
          { status: 200 },
        ),
      );
    mount();
    fillAndSubmit("Confirmed by operator");
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Retry this same intent"),
    );
    expect(refresh).not.toHaveBeenCalled();
    const command = submitLanternCommand.mock.calls[0]![0];
    const key = submitLanternCommand.mock.calls[0]![1];
    fillAndSubmit("Confirmed by operator");
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(2),
    );
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(command);
    expect(submitLanternCommand.mock.calls[1]![1]).toBe(key);
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Retry this same intent"),
    );
    expect(refresh).not.toHaveBeenCalled();
  });

  it("turns stale-version refusal into explicit re-review and never reports success", async () => {
    submitLanternCommand.mockResolvedValue(
      new Response(JSON.stringify({ error: "stale_version" }), { status: 409 }),
    );
    mount();
    fillAndSubmit();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Review the latest version"),
    );
    expect(container.querySelector("form")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});
