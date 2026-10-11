// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorMastodonRecoveryAttribution } from "../src/components/OperatorMastodonRecoveryAttribution.js";
const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const app = "11111111-1111-4111-8111-111111111111",
  action = "22222222-2222-4222-8222-222222222222",
  observation = "33333333-3333-4333-8333-333333333333";
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  vi.clearAllMocks();
});
async function mount(dispatchGapId?: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <OperatorMastodonRecoveryAttribution
        applicationId={app}
        actionId={action}
        observationId={observation}
        {...(dispatchGapId ? { dispatchGapId } : {})}
        expectedObservationSha256={"a".repeat(64)}
      />,
    ),
  );
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  (container.querySelector('[name="reason"]') as HTMLInputElement).value =
    "Inspected candidate";
  const checkbox = container.querySelector(
    '[name="acknowledged"]',
  ) as HTMLInputElement;
  checkbox.checked = true;
  return {
    container,
    checkbox,
    rerender: async (digest: string, nextGapId = dispatchGapId) =>
      act(async () =>
        root.render(
          <OperatorMastodonRecoveryAttribution
            applicationId={app}
            actionId={action}
            observationId={observation}
            {...(nextGapId ? { dispatchGapId: nextGapId } : {})}
            expectedObservationSha256={digest}
          />,
        ),
      ),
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
        evidenceId: observation,
        actorId: "operator",
        input: command.input,
        recordedAt: new Date().toISOString(),
        judgment: "operator_attributed_candidate",
        actionMaterialized: false,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      },
    }),
  };
}
describe("operator recovery attribution judgment", () => {
  it("refuses an otherwise valid gap receipt added to an original no-gap request", async () => {
    const dispatchGapId = "44444444-4444-4444-8444-444444444444";
    submitLanternCommand.mockImplementationOnce((command) => {
      const response = success(command);
      return {
        ...response,
        json: async () => {
          const body = await response.json();
          return {
            result: {
              ...body.result,
              input: { ...command.input, dispatchGapId },
              gapProvenance: {
                kind: "local_dispatch_gap",
                dispatchGapId,
                providerResultId: null,
              },
            },
          };
        },
      };
    });
    const t = await mount();
    await t.submit();
    const saved = submitLanternCommand.mock.calls[0]![0];
    expect(refresh).not.toHaveBeenCalled();
    expect(t.container.textContent).toContain("Attribution not confirmed");
    submitLanternCommand.mockImplementationOnce(success);
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(saved);
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("retains diagnostic gap identity after ambiguity and refuses a receipt without its provenance", async () => {
    const dispatchGapId = "44444444-4444-4444-8444-444444444444";
    submitLanternCommand.mockRejectedValueOnce(new Error("interrupted"));
    const t = await mount(dispatchGapId);
    expect(t.container.textContent).toContain(
      "Publication acceptance remains blocked",
    );
    await t.submit();
    const saved = submitLanternCommand.mock.calls[0]![0];
    expect(saved.input.dispatchGapId).toBe(dispatchGapId);
    const changedGapId = "55555555-5555-4555-8555-555555555555";
    await t.rerender("b".repeat(64), changedGapId);
    expect(t.container.textContent).toContain(dispatchGapId);
    expect(t.container.textContent).not.toContain(changedGapId);
    submitLanternCommand.mockImplementationOnce(success);
    await t.submit();
    expect(refresh).not.toHaveBeenCalled();
    submitLanternCommand.mockImplementationOnce((command) => {
      const response = success(command);
      return {
        ...response,
        json: async () => {
          const body = await response.json();
          return {
            result: {
              ...body.result,
              gapProvenance: {
                kind: "local_dispatch_gap",
                dispatchGapId,
                providerResultId: null,
              },
            },
          };
        },
      };
    });
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(saved);
    expect(submitLanternCommand.mock.calls[2]![0]).toEqual(saved);
    expect(refresh).toHaveBeenCalledOnce();
    expect(t.container.textContent).toContain(
      "No action state or publishing permissions were changed",
    );
  });
  it("keeps the saved logical operation when an immutable target's digest prop changes after ambiguity", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("interrupted"));
    const t = await mount();
    await t.submit();
    const saved = submitLanternCommand.mock.calls[0]![0];
    await t.rerender("b".repeat(64));
    expect(t.checkbox.disabled).toBe(true);
    submitLanternCommand.mockImplementationOnce(async (command) =>
      success(command),
    );
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(saved);
    expect(
      submitLanternCommand.mock.calls[1]![0].input.expectedObservationSha256,
    ).toBe("a".repeat(64));
    expect(t.container.textContent).toContain("Attribution recorded");
  });
  it("suppresses duplicate submissions while the first request is in flight", async () => {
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
    const command = submitLanternCommand.mock.calls[0]![0];
    await act(async () => {
      settle!(success(command));
    });
    expect(t.container.textContent).toContain("Attribution recorded");
  });
  it("requires explicit acknowledgment before dispatch", async () => {
    const t = await mount();
    t.checkbox.checked = false;
    await t.submit();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(t.container.textContent).toContain("acknowledge");
  });
  it("reuses the exact command after ambiguity, then confirms evidence without execution authority", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("interrupted"));
    const t = await mount();
    await t.submit();
    const command = submitLanternCommand.mock.calls[0]![0];
    expect(t.container.textContent).toContain("unconfirmed");
    expect(t.checkbox.disabled).toBe(true);
    submitLanternCommand.mockImplementationOnce(async (c) => success(c));
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(command);
    expect(t.container.textContent).toContain(
      "No action state or publishing permissions were changed",
    );
    expect(t.container.textContent).not.toContain("Action remains reconciling");
    expect(refresh).toHaveBeenCalledOnce();
    expect(t.container.querySelector("button")!.disabled).toBe(true);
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
        const response = success(c);
        const body = await response.json();
        if (kind === "wrong-scope") body.result.applicationId = action;
        if (kind === "wrong-input")
          body.result.input = { ...c.input, observationId: action };
        if (kind === "permission") body.result.replayPermissionGranted = true;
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
