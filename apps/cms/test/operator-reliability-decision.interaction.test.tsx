// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityReliabilityOverviewItem } from "@lantern/db";
import { OperatorReliabilityDecision } from "../src/components/OperatorReliabilityDecision.js";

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
  config: { id: "44444444-4444-4444-8444-444444444444" },
  latestScorecard: {
    id: "22222222-2222-4222-8222-222222222222",
    windowEnd: "2026-10-04T10:00:00.000Z",
    evaluation: { recommendation: "downgrade" },
  },
  latestDecision: null,
  capabilityKill: null,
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
  await act(async () => button(label).click());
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
      <OperatorReliabilityDecision applicationId={applicationId} item={item} />,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("reliability decision interaction", () => {
  it("previews a kill and replays the identical decision after an uncertain response", async () => {
    await act(async () => {
      changeValue(container.querySelector("select")!, "accept");
      changeValue(
        container.querySelector('input:not([type="checkbox"])')!,
        "Repeated provider failures",
      );
    });
    const checkbox = container.querySelector(
      'input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(checkbox).not.toBeNull();
    await act(async () => checkbox.click());
    await click("Review decision");
    expect(container.textContent).toContain(
      "Confirming will kill this capability",
    );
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
        json: async () => ({
          result: { authorityChange: "capability_killed" },
        }),
      });
    await click("Confirm decision");
    expect(container.textContent).toContain("Decision outcome uncertain");
    await click("Retry identical decision");
    expect(submitLanternCommand).toHaveBeenCalledTimes(2);
    const first = submitLanternCommand.mock.calls[0]![0];
    expect(first.input.applyKill).toBe(true);
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(first);
    expect(container.textContent).toContain("capability killed");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("treats a definite refusal as final", async () => {
    await act(async () => {
      changeValue(
        container.querySelector('input:not([type="checkbox"])')!,
        "Need more evidence",
      );
    });
    await click("Review decision");
    submitLanternCommand.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => {
        throw new SyntaxError("HTML response");
      },
    });
    await click("Confirm decision");
    expect(container.textContent).toContain("Decision rejected (400)");
    expect(container.textContent).not.toContain("Retry identical decision");
  });

  it.each([
    { message: null, error: null },
    { message: null, error: "denied" },
    { issues: [{ message: null }], message: null, error: null },
    { issues: [null, {}, 42], message: null, error: null },
    { issues: { unexpected: true }, message: null, error: null },
    { issues: [null, { message: "" }], message: null, error: "denied" },
  ])("keeps a refusal with nullable messages final: %j", async (body) => {
    await act(async () => {
      changeValue(
        container.querySelector('input:not([type="checkbox"])')!,
        "Need more evidence",
      );
    });
    await click("Review decision");
    submitLanternCommand.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => body,
    });
    await click("Confirm decision");
    expect(container.textContent).toContain(
      body.error === "denied" ? "denied" : "Decision rejected (400)",
    );
    expect(container.textContent).not.toContain("Retry identical decision");
    expect(container.textContent).not.toContain("Outcome uncertain");
    expect(submitLanternCommand).toHaveBeenCalledOnce();
  });

  it("drops a hidden kill request when the recommendation changes", async () => {
    await act(async () => {
      changeValue(container.querySelector("select")!, "accept");
      changeValue(
        container.querySelector('input:not([type="checkbox"])')!,
        "Review this scorecard",
      );
      (
        container.querySelector('input[type="checkbox"]') as HTMLInputElement
      ).click();
    });
    const promoted = {
      ...item,
      latestScorecard: {
        ...item.latestScorecard!,
        id: "55555555-5555-4555-8555-555555555555",
        evaluation: {
          ...item.latestScorecard!.evaluation,
          recommendation: "promote" as const,
        },
      },
    };
    await act(async () => {
      root.render(
        <OperatorReliabilityDecision
          applicationId={applicationId}
          item={promoted}
        />,
      );
    });
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    await click("Review decision");
    expect(container.textContent).toContain(
      "Accepting promotion never raises autonomy",
    );
    expect(container.textContent).not.toContain("Confirming will kill");
  });

  it("blocks confirmation when a reviewed scorecard is superseded", async () => {
    await act(async () => {
      changeValue(
        container.querySelector('input:not([type="checkbox"])')!,
        "Need more evidence",
      );
    });
    await click("Review decision");
    await act(async () => {
      root.render(
        <OperatorReliabilityDecision
          applicationId={applicationId}
          item={{
            ...item,
            latestScorecard: {
              ...item.latestScorecard!,
              id: "55555555-5555-4555-8555-555555555555",
            },
          }}
        />,
      );
    });
    expect(container.textContent).toContain("is stale");
    expect(button("Confirm decision").disabled).toBe(true);
  });
});
