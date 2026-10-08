// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorMastodonDispatchGap } from "../src/components/OperatorMastodonDispatchGap.js";
import { dispatchGapFixture } from "../../../test-support/mastodon-dispatch-gap-fixture.js";
const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  vi.clearAllMocks();
});
async function mount() {
  const r = dispatchGapFixture();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <OperatorMastodonDispatchGap
        applicationId={r.applicationId}
        actionId={r.input.actionId}
        dispatchStartedId={r.started.id}
        expectedStartedSha256={r.input.expectedStartedSha256}
      />,
    ),
  );
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  (container.querySelector('[name="reason"]') as HTMLInputElement).value =
    r.input.reason;
  const checkbox = container.querySelector(
    '[name="acknowledged"]',
  ) as HTMLInputElement;
  checkbox.checked = true;
  return {
    container,
    checkbox,
    submit: async () =>
      act(async () => {
        container
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
      }),
  };
}
function success(c: { input: unknown }) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ result: { ...dispatchGapFixture(), input: c.input } }),
  };
}
describe("operator dispatch-gap quarantine", () => {
  it("requires uncertainty acknowledgment before sending", async () => {
    const t = await mount();
    t.checkbox.checked = false;
    await t.submit();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(t.container.textContent).toContain("acknowledge");
  });
  it("retains an exact request through ambiguity and confirms only the historical receipt", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("interrupted"));
    const t = await mount();
    await t.submit();
    const c = submitLanternCommand.mock.calls[0]![0];
    expect(c.type).toBe("social_publication.recovery.quarantine_gap");
    expect(t.container.textContent).toContain("unconfirmed");
    expect(t.checkbox.disabled).toBe(true);
    submitLanternCommand.mockImplementationOnce(async (command) =>
      success(command),
    );
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(c);
    expect(t.container.textContent).toContain(
      "not the current action state or provider outcome",
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(t.container.querySelector("button")!.disabled).toBe(true);
  });
  it("suppresses repeated submissions while in flight", async () => {
    let settle: ((value: ReturnType<typeof success>) => void) | undefined;
    submitLanternCommand.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const t = await mount();
    await t.submit();
    await t.submit();
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    expect(t.container.querySelector("button")!.disabled).toBe(true);
    await act(async () =>
      settle!(success(submitLanternCommand.mock.calls[0]![0])),
    );
    expect(t.container.textContent).toContain("Dispatch gap recorded");
  });
  it.each([
    "scope",
    "input",
    "authority",
    "provider-proof",
    "malformed",
    "refused",
  ])("does not confirm %s", async (kind) => {
    submitLanternCommand.mockImplementationOnce(async (c) => {
      const response = success(c);
      const body = await response.json();
      if (kind === "scope") body.result.applicationId = body.result.evidenceId;
      if (kind === "input")
        body.result.input = { ...c.input, reason: "different" };
      if (kind === "authority")
        return {
          ...response,
          json: async () => ({
            result: { ...body.result, replayPermissionGranted: true },
          }),
        };
      if (kind === "provider-proof")
        return {
          ...response,
          json: async () => ({
            result: { ...body.result, providerOutcomeKnown: true },
          }),
        };
      if (kind === "malformed") return { ...response, json: async () => null };
      return {
        ...response,
        ok: kind !== "refused",
        status: kind === "refused" ? 409 : 200,
        json: async () => body,
      };
    });
    const t = await mount();
    await t.submit();
    expect(t.container.textContent).toContain("not confirmed");
    expect(refresh).not.toHaveBeenCalled();
    expect(t.container.querySelector("button")!.textContent).toContain(
      "Retry saved",
    );
  });
});
