// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorMastodonRecoveryRead } from "../src/components/OperatorMastodonRecoveryRead.js";
const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const app = "11111111-1111-4111-8111-111111111111";
const action = "22222222-2222-4222-8222-222222222222";
const started = "33333333-3333-4333-8333-333333333333";
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  vi.clearAllMocks();
});
async function mount(dispatchGapId: string | null = null) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <OperatorMastodonRecoveryRead
        applicationId={app}
        actionId={action}
        dispatchStartedId={started}
        dispatchGapId={dispatchGapId}
      />,
    );
  });
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  const input = container.querySelector("input")!;
  input.value = "Investigate interrupted publication";
  return {
    container,
    submit: async () => {
      await act(async () => {
        container
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
      });
    },
  };
}
describe("operator Mastodon recovery reader", () => {
  it("uses a new request only for an explicit separate diagnostic read of the same gap", async () => {
    const gap = "44444444-4444-4444-8444-444444444444";
    submitLanternCommand.mockImplementation(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          id: crypto.randomUUID(),
          applicationId: app,
          capability: "social.publication.reconcile.mastodon",
          input: command.input,
        },
      }),
    }));
    const t = await mount(gap);
    await t.submit();
    const first = submitLanternCommand.mock.calls[0]![0];
    await t.submit();
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    const separate = [...t.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Start a separate recovery read",
    );
    expect(separate).toBeDefined();
    await act(async () => separate!.click());
    await t.submit();
    const second = submitLanternCommand.mock.calls[1]![0];
    expect(second.input.requestId).not.toBe(first.input.requestId);
    expect(second.input).toMatchObject({
      dispatchGapId: gap,
      dispatchStartedId: started,
      actionId: action,
    });
    expect(t.container.textContent).toContain("Publishing remains blocked");
  });
  it("preserves the exact gap source and request through an ambiguous retry", async () => {
    const gap = "44444444-4444-4444-8444-444444444444";
    submitLanternCommand.mockRejectedValueOnce(new Error("ambiguous response"));
    const t = await mount(gap);
    expect(t.container.textContent).toContain(
      "diagnostic worker read bound to this local dispatch-gap receipt",
    );
    expect(t.container.textContent).not.toContain("this uncertain dispatch");
    expect(t.container.textContent).toContain(`Gap receipt: ${gap}`);
    expect(t.container.textContent).toContain(`Dispatch intent: ${started}`);
    await t.submit();
    const first = submitLanternCommand.mock.calls[0]![0];
    expect(first).toMatchObject({
      applicationId: app,
      input: { dispatchGapId: gap, dispatchStartedId: started },
    });
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(first);
  });
  it("surfaces a current HTTP refusal without claiming that earlier queue attempts did not commit", async () => {
    submitLanternCommand.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: "MastodonDispatchStateError" }),
    });
    const t = await mount();
    await t.submit();
    expect(t.container.textContent).toContain(
      "Queue request refused (HTTP 409)",
    );
    expect(t.container.textContent).toContain(
      "does not resolve any earlier unconfirmed attempt",
    );
    expect(t.container.textContent).not.toContain("Queue outcome unconfirmed");
    expect(refresh).not.toHaveBeenCalled();
  });
  it("retains request identity after ambiguity and refuses a mismatched confirmation", async () => {
    submitLanternCommand.mockRejectedValueOnce(
      new Error("Network interrupted"),
    );
    const t = await mount();
    await t.submit();
    const first = submitLanternCommand.mock.calls[0]![0];
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          id: crypto.randomUUID(),
          applicationId: "44444444-4444-4444-8444-444444444444",
          capability: "social.publication.reconcile.mastodon",
          input: command.input,
        },
      }),
    }));
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(first);
    expect(refresh).not.toHaveBeenCalled();
    expect(t.container.textContent).toContain("Queue outcome unconfirmed");
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          id: crypto.randomUUID(),
          applicationId: app,
          capability: "social.publication.reconcile.mastodon",
          input: command.input,
        },
      }),
    }));
    await t.submit();
    expect(submitLanternCommand.mock.calls[2]![0]).toEqual(first);
    expect(refresh).toHaveBeenCalledOnce();
    expect(t.container.textContent).toContain("Publishing remains blocked");
    expect(
      t.container.querySelector<HTMLButtonElement>("button[type=submit]")!
        .disabled,
    ).toBe(true);
    expect(first.type).toBe("social_publication.recovery.read");
  });
  it("blocks concurrent submissions and does not send an invalid audit reason", async () => {
    const t = await mount();
    t.container.querySelector("input")!.value = " ";
    await t.submit();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    t.container.querySelector("input")!.value = "Inspect safely";
    let reject: ((e: Error) => void) | undefined;
    submitLanternCommand.mockReturnValueOnce(
      new Promise((_resolve, no) => {
        reject = no;
      }),
    );
    await act(async () => {
      t.container
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    await t.submit();
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    await act(async () => {
      reject?.(new Error("Ambiguous"));
    });
  });
});
