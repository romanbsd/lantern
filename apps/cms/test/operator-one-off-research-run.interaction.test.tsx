// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperatorOneOffResearchRun } from "../src/components/OperatorOneOffResearchRun.js";

const { submitLanternCommand } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));

const applicationId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
const runId = "55555555-5555-4555-8555-555555555555";
let dispose: (() => Promise<void>) | undefined;
let rerenderApplication:
  ((id: string, name: string) => Promise<void>) | undefined;

beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal("crypto", { randomUUID: () => requestId });
});
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  rerenderApplication = undefined;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mount(
  status: "draft" | "active" = "active",
  modelEnabled = true,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const overview = (id: string, name: string) => ({
    id,
    name,
    status,
    controls: {
      modelActionsEnabled: modelEnabled,
      externalActionsEnabled: false,
      publishingEnabled: false,
    },
    monthlyLimitMicros: "20000000",
    spentMicros: "0",
  });
  rerenderApplication = async (id, name) => {
    await act(async () =>
      root.render(<OperatorOneOffResearchRun overview={overview(id, name)} />),
    );
  };
  await act(async () =>
    root.render(
      <OperatorOneOffResearchRun
        overview={overview(applicationId, "Mycologist")}
      />,
    ),
  );
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return container;
}

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

async function click(container: HTMLElement, label: string) {
  await act(async () => button(container, label).click());
}

function accepted() {
  return {
    ok: true,
    status: 200,
    json: async () => ({ result: { id: runId, status: "queued" } }),
  };
}

describe("one-off researcher UI", () => {
  it("does not show an old application's late receipt after switching applications", async () => {
    let settle: ((value: ReturnType<typeof accepted>) => void) | undefined;
    submitLanternCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const container = await mount();
    await click(container, "Review one-off run");
    await click(container, "Queue researcher run");
    await rerenderApplication?.(
      "11111111-1111-4111-8111-111111111111",
      "Spore",
    );
    await act(async () => settle!(accepted()));
    expect(container.textContent).toContain("market evidence for Spore");
    expect(container.textContent).not.toContain(`Run ${runId}`);
  });
  it("clears a pending command when the application changes without remounting", async () => {
    const container = await mount();
    await click(container, "Review one-off run");
    await rerenderApplication?.(
      "11111111-1111-4111-8111-111111111111",
      "Spore",
    );
    expect(container.textContent).not.toContain("Queue researcher run");
    expect(container.textContent).toContain("market evidence for Spore");
    await click(container, "Review one-off run");
    submitLanternCommand.mockResolvedValueOnce(accepted());
    await click(container, "Queue researcher run");
    expect(submitLanternCommand.mock.calls[0]![0]).toMatchObject({
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: { objective: expect.stringContaining("Spore") },
    });
  });
  it("restores an ambiguous request after reload and replays the same command", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("connection dropped"));
    let container = await mount();
    await click(container, "Review one-off run");
    await click(container, "Queue researcher run");
    const first = submitLanternCommand.mock.calls[0]![0];
    expect(container.textContent).toContain("Queue outcome is unknown");
    await dispose?.();
    dispose = undefined;
    container = await mount();
    expect(container.textContent).toContain("Queue outcome is unknown");
    submitLanternCommand.mockResolvedValueOnce(accepted());
    await click(container, "Retry same request");
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(first);
    expect(sessionStorage.length).toBe(0);
  });
  it("reuses the request ID after a definite rejection when the objective is unchanged", async () => {
    submitLanternCommand.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ message: "Model actions disabled" }),
    });
    const container = await mount();
    await click(container, "Review one-off run");
    await click(container, "Queue researcher run");
    const first = submitLanternCommand.mock.calls[0]![0];
    expect(container.textContent).toContain("Model actions disabled");
    submitLanternCommand.mockResolvedValueOnce(accepted());
    await click(container, "Review one-off run");
    await click(container, "Queue researcher run");
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(first);
  });
  it.each([
    ["draft", true],
    ["active", false],
  ] as const)(
    "keeps queue disabled for %s/model=%s",
    async (status, enabled) => {
      const container = await mount(status, enabled);
      expect(button(container, "Review one-off run").disabled).toBe(true);
      expect(container.textContent).toContain("Activate this application");
      expect(submitLanternCommand).not.toHaveBeenCalled();
    },
  );

  it("shows intent before one fixed-scope run and links the receipt", async () => {
    submitLanternCommand.mockResolvedValueOnce(accepted());
    const container = await mount();
    await click(container, "Review one-off run");
    expect(container.textContent).toContain(
      "Role researcher · marketing.research",
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    await click(container, "Queue researcher run");
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    expect(submitLanternCommand.mock.calls[0]![0]).toMatchObject({
      type: "research.run_once",
      applicationId,
      requestId,
      input: { objective: expect.stringContaining("Mycologist") },
    });
    expect(container.textContent).toContain(`Run ${runId}: queued`);
    expect(
      container.querySelector(
        `a[href="/applications/${applicationId}/runs/${runId}"]`,
      ),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("Retry same request");
  });

  it("retains the exact command after an uncertain response and blocks double submit", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("connection dropped"));
    const container = await mount();
    await click(container, "Review one-off run");
    await click(container, "Queue researcher run");
    expect(container.textContent).toContain("Queue outcome is unknown");
    const first = submitLanternCommand.mock.calls[0]![0];
    let settle: ((value: ReturnType<typeof accepted>) => void) | undefined;
    submitLanternCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    await click(container, "Retry same request");
    await click(container, "Retry same request");
    expect(submitLanternCommand).toHaveBeenCalledTimes(2);
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(first);
    await act(async () => settle!(accepted()));
    expect(container.textContent).toContain(`Run ${runId}: queued`);
  });

  it("keeps the same request when a successful response lacks its run receipt", async () => {
    submitLanternCommand.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ result: {} }),
    });
    const container = await mount();
    await click(container, "Review one-off run");
    await click(container, "Queue researcher run");
    expect(container.textContent).toContain("lacked a run receipt");
    const first = submitLanternCommand.mock.calls[0]![0];
    submitLanternCommand.mockResolvedValueOnce(accepted());
    await click(container, "Retry same request");
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(first);
  });
});
