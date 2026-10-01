// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaidMediaBinding } from "@lantern/db";
import { OperatorPaidMediaControls } from "../src/components/OperatorPaidMediaControls.js";

const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const applicationId = "11111111-1111-4111-8111-111111111111";
const bindingId = "22222222-2222-4222-8222-222222222222";
const connectionId = "33333333-3333-4333-8333-333333333333";
const connection = {
  id: connectionId,
  displayName: "Google Ads read-only",
  accountIdentity: "adport://google/accounts/1234567890",
  enabled: true,
};
const binding = {
  id: bindingId,
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId,
  connectionId,
  upstreamProvider: "google",
  providerAccountId: "1234567890",
  accountIdentity: connection.accountIdentity,
  monthlySpendCeilingMicros: 100_000_000,
  ceilingWarningPercent: 80,
  allowedCampaignIds: ["123"],
  reportingTimezone: "UTC",
  currency: "USD",
  enabled: true,
  attributionModel: "provider-reported",
  attributionWindow: "30d_click",
  createdBy: "operator",
} satisfies PaidMediaBinding;

let container: HTMLDivElement;
let root: Root;

async function render(
  bindings: PaidMediaBinding[] = [binding],
  connections: (typeof connection)[] = [connection],
) {
  await act(async () => {
    root.render(
      <OperatorPaidMediaControls
        applicationId={applicationId}
        connections={connections}
        bindings={bindings}
      />,
    );
  });
}

async function setInput(label: string, value: string) {
  const input = [...container.querySelectorAll("input")].find((item) =>
    item.closest("label")?.textContent?.includes(label),
  );
  if (!input) throw new Error(`Input not found: ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  submitLanternCommand.mockReset();
  refresh.mockReset();
  vi.stubGlobal("crypto", {
    randomUUID: () => "44444444-4444-4444-8444-444444444444",
  });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("paid-media operator controls", () => {
  it("does not offer collection after its connection is revoked", async () => {
    await render([binding], []);
    expect(container.textContent).toContain("Collection unavailable");
    const queue = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Queue read-only"),
    )!;
    expect(queue.disabled).toBe(true);
    await act(async () => {
      queue.click();
    });
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });

  it("shows local binding validation and a safe fallback for malformed upstream errors", async () => {
    await render([]);
    await setInput("Monthly warning ceiling", "100");
    await setInput("Allowed campaign IDs", "duplicate, duplicate");
    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(container.textContent).toContain("Duplicate campaign");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    await setInput("Allowed campaign IDs", "123");
    submitLanternCommand.mockResolvedValueOnce(
      new Response("not JSON", { status: 503 }),
    );
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(container.textContent).toContain("Command failed (503)");
  });

  it("starts a new request when collection bounds change after an ambiguous failure", async () => {
    vi.stubGlobal("crypto", {
      randomUUID: vi
        .fn()
        .mockReturnValueOnce("44444444-4444-4444-8444-444444444444")
        .mockReturnValueOnce("55555555-5555-4555-8555-555555555555"),
    });
    submitLanternCommand.mockRejectedValueOnce(new Error("Connection lost"));
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ run: { id: "run-2" } }),
    );
    await render();
    const queue = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Queue read-only"),
    )!;
    await act(async () => {
      queue.click();
    });
    await setInput("Lookback days", "5");
    await act(async () => {
      queue.click();
    });
    expect(submitLanternCommand.mock.calls[0]?.[0].input.requestId).toBe(
      "44444444-4444-4444-8444-444444444444",
    );
    expect(submitLanternCommand.mock.calls[1]?.[0].input.requestId).toBe(
      "55555555-5555-4555-8555-555555555555",
    );
    expect(submitLanternCommand.mock.calls[1]?.[0].input.lookbackDays).toBe(5);
  });

  it("refuses invalid lookback locally and uses fresh intent after a definite policy rejection", async () => {
    vi.stubGlobal("crypto", {
      randomUUID: vi
        .fn()
        .mockReturnValueOnce("44444444-4444-4444-8444-444444444444")
        .mockReturnValueOnce("55555555-5555-4555-8555-555555555555"),
    });
    submitLanternCommand
      .mockResolvedValueOnce(
        Response.json(
          { error: "PaidMediaCollectionRejected" },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ run: { id: "run-2" } }));
    await render();
    await setInput("Lookback days", "0");
    const queue = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Queue read-only"),
    )!;
    await act(async () => {
      queue.click();
    });
    expect(container.textContent).toContain("Lookback must be 1–14 days");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    await setInput("Lookback days", "3");
    await act(async () => {
      queue.click();
    });
    expect(container.textContent).toContain("PaidMediaCollectionRejected");
    await act(async () => {
      queue.click();
    });
    expect(submitLanternCommand.mock.calls[0]?.[0].input.requestId).toBe(
      "44444444-4444-4444-8444-444444444444",
    );
    expect(submitLanternCommand.mock.calls[1]?.[0].input.requestId).toBe(
      "55555555-5555-4555-8555-555555555555",
    );
  });

  it("queues a scoped read-only collection and reuses the request id after an ambiguous network failure", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("Connection lost"));
    submitLanternCommand.mockResolvedValueOnce(
      Response.json({ run: { id: "run-1" } }),
    );
    await render();
    const queue = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Queue read-only"),
    )!;
    await act(async () => {
      queue.click();
    });
    expect(container.textContent).toContain("Connection lost");
    await act(async () => {
      queue.click();
    });
    expect(submitLanternCommand).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: "paid_media.collection.queue",
        applicationId,
        input: expect.objectContaining({
          requestId: "44444444-4444-4444-8444-444444444444",
          bindingId,
          lookbackDays: 3,
        }),
      }),
    );
    expect(submitLanternCommand.mock.calls[1]?.[0].input.requestId).toBe(
      submitLanternCommand.mock.calls[0]?.[0].input.requestId,
    );
    expect(container.textContent).toContain("Read-only reconciliation queued");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("validates local collection bounds and creates a binding from a saved connection", async () => {
    submitLanternCommand.mockResolvedValue(
      Response.json({ binding: { id: bindingId } }),
    );
    await render([]);
    await setInput("Monthly warning ceiling", "100.25");
    await setInput("Currency", "EUR");
    await setInput("Reporting timezone", "America/New_York");
    await setInput("Allowed campaign IDs", "123, 456");
    await setInput("Attribution model", "data_driven");
    await setInput("Attribution window", "7d_click");
    await setInput("Warning at % of ceiling", "75");
    const account = container.querySelector("select")!;
    await act(async () => {
      account.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const form = container.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "paid_media.binding.create",
        applicationId,
        input: expect.objectContaining({
          connectionId,
          upstreamProvider: "google",
          providerAccountId: "1234567890",
          monthlySpendCeilingMicros: 100_250_000,
          currency: "EUR",
          reportingTimezone: "America/New_York",
          attributionModel: "data_driven",
          attributionWindow: "7d_click",
          ceilingWarningPercent: 75,
          allowedCampaignIds: ["123", "456"],
        }),
      }),
    );
    expect(container.textContent).toContain("Account binding saved");
  });
});
