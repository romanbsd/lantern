// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityReliabilityOverviewItem } from "@lantern/db";
import { OperatorReliabilityControls } from "../src/components/OperatorReliabilityControls.js";

const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const applicationId = "11111111-1111-4111-8111-111111111111";
const item = {
  config: {
    id: "22222222-2222-4222-8222-222222222222",
    version: 1,
    config: {
      capability: "support.chatwoot.human_assist",
      actionType: "private_note",
      windowDays: 30,
      minCompletedActions: 20,
      maxFailureRateBps: 500,
      maxUnresolvedReconciliationRateBps: 500,
      maxSeriousIncidents: 0,
      minEvidenceCoverageBps: 8000,
      reviewer: null,
      outcomeConfidence: null,
      cost: null,
    },
  },
} as CapabilityReliabilityOverviewItem;

let container: HTMLDivElement;
let root: Root;

function button(label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent?.includes(label),
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
}

function changeValue(
  element: HTMLInputElement | HTMLSelectElement,
  value: string,
) {
  const descriptor = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element),
    "value",
  );
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("change", { bubbles: true }));
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", {
    randomUUID: () => "33333333-3333-4333-8333-333333333333",
  });
  submitLanternCommand.mockReset();
  refresh.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <OperatorReliabilityControls
        applicationId={applicationId}
        items={[item]}
        serverNow="2026-10-03T12:00:00.000Z"
      />,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("reliability controls interaction", () => {
  it("previews, confirms, and replays the identical config command after an ambiguous response", async () => {
    await act(async () => {
      changeValue(container.querySelector("select")!, item.config.id);
      changeValue(container.querySelector("input")!, "Review thresholds");
    });
    await click("Review configuration revision");
    expect(container.textContent).toContain("Review before saving");
    expect(submitLanternCommand).not.toHaveBeenCalled();

    submitLanternCommand
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        json: async () => ({ message: "Gateway unavailable" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result: { config: { id: item.config.id } } }),
      });
    await click("Confirm and save");
    expect(container.textContent).toContain("Outcome uncertain");
    await click("Retry identical operation");
    expect(submitLanternCommand).toHaveBeenCalledTimes(2);
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(
      submitLanternCommand.mock.calls[0]![0],
    );
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("treats a definite rejection as final without offering a retry", async () => {
    submitLanternCommand.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => {
        throw new SyntaxError("HTML response");
      },
    });
    await click("Recompute");
    expect(container.textContent).toContain("Command rejected (400)");
    expect(container.textContent).not.toContain("Retry identical operation");
  });

  it("clears a superseded selection when the refreshed overview changes", async () => {
    await act(async () => {
      changeValue(container.querySelector("select")!, item.config.id);
      changeValue(container.querySelector("input")!, "Review thresholds");
    });
    expect((container.querySelector("select") as HTMLSelectElement).value).toBe(
      item.config.id,
    );
    await act(async () => {
      root.render(
        <OperatorReliabilityControls
          applicationId={applicationId}
          items={[]}
          serverNow="2026-10-03T12:00:05.000Z"
        />,
      );
    });
    expect((container.querySelector("select") as HTMLSelectElement).value).toBe(
      "",
    );
  });
});
