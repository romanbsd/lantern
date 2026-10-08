// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorMastodonRecoveryAcceptance } from "../src/components/OperatorMastodonRecoveryAcceptance.js";
const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const app = "11111111-1111-4111-8111-111111111111",
  action = "22222222-2222-4222-8222-222222222222",
  evidence = "33333333-3333-4333-8333-333333333333";
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  vi.clearAllMocks();
});
async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <OperatorMastodonRecoveryAcceptance
        applicationId={app}
        actionId={action}
      />,
    ),
  );
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  for (const [name, value] of Object.entries({
    attributionEvidenceId: evidence,
    expectedAttributionSha256: "a".repeat(64),
    reason: "Explicitly accept historical publication",
  }))
    (container.querySelector(`[name="${name}"]`) as HTMLInputElement).value =
      value;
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
function success(command: { applicationId: string; input: unknown }) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      result: {
        applicationId: command.applicationId,
        input: command.input,
        evidenceId: evidence,
        publicationEvidenceId: evidence,
        actorId: "operator",
        observationId: evidence,
        verifiedStatusSha256: "a".repeat(64),
        verifiedAt: new Date().toISOString(),
        recordedAt: new Date().toISOString(),
        actionMaterialized: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      },
    }),
  };
}
describe("operator verified publication acceptance", () => {
  it("requires explicit acceptance before sending the command", async () => {
    const t = await mount();
    t.checkbox.checked = false;
    await t.submit();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(t.container.textContent).toContain("acknowledgment");
  });
  it("retains exact identity after ambiguity and confirms only receipt history, not current guard state", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("interrupted"));
    const t = await mount();
    await t.submit();
    const command = submitLanternCommand.mock.calls[0]![0];
    expect(t.container.textContent).toContain("unconfirmed");
    expect(t.checkbox.disabled).toBe(true);
    submitLanternCommand.mockImplementationOnce(async (c) => success(c));
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(command);
    expect(t.container.textContent).toContain("No new publication sent");
    expect(refresh).toHaveBeenCalledOnce();
    expect(t.container.querySelector("button")!.disabled).toBe(true);
  });
  it("suppresses duplicate in-flight requests", async () => {
    let settle: ((v: ReturnType<typeof success>) => void) | undefined;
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
    const command = submitLanternCommand.mock.calls[0]![0];
    await act(async () => settle!(success(command)));
  });
  it.each(["refused", "wrong-scope", "wrong-input", "permission", "malformed"])(
    "does not confirm %s responses",
    async (kind) => {
      submitLanternCommand.mockImplementationOnce(async (c) => {
        if (kind === "refused")
          return {
            ok: false,
            status: 409,
            json: async () => ({ error: "stale" }),
          };
        const response = success(c),
          body = await response.json();
        if (kind === "wrong-scope") body.result.applicationId = action;
        if (kind === "wrong-input")
          body.result.input = { ...c.input, actionId: evidence };
        if (kind === "permission") body.result.dispatchPermissionGranted = true;
        if (kind === "malformed")
          return { ok: true, status: 200, json: async () => null };
        return { ...response, json: async () => body };
      });
      const t = await mount();
      await t.submit();
      expect(t.container.textContent).toContain("not confirmed");
      expect(refresh).not.toHaveBeenCalled();
      expect(t.container.querySelector("button")!.textContent).toContain(
        "Retry saved",
      );
    },
  );
});
