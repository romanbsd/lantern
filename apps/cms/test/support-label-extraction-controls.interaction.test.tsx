// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationConnectionEndpointViewSchema } from "@lantern/contracts";
import { SupportLabelExtractionControls } from "../src/components/SupportLabelExtractionControls.js";

const { submitLanternCommand } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));

const applicationId = "11111111-1111-4111-8111-111111111111";
const endpoint = IntegrationConnectionEndpointViewSchema.parse({
  id: "22222222-2222-4222-8222-222222222222",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId,
  connectionId: "33333333-3333-4333-8333-333333333333",
  provider: "chatwoot",
  endpointKind: "support_inbox",
  externalAccountId: "42",
  externalEndpointId: "7",
  authenticationScheme: "chatwoot-hmac-sha256-v1",
  revision: 1,
  enabled: true,
  callbackPath: "/webhooks/chatwoot/22222222-2222-4222-8222-222222222222",
  createdAt: "2026-10-20T00:00:00.000Z",
  updatedAt: "2026-10-20T00:00:00.000Z",
});
let dispose: (() => Promise<void>) | undefined;

afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  vi.clearAllMocks();
});

async function mount(endpoints: (typeof endpoint)[] = [endpoint]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (options: (typeof endpoint)[]) =>
    act(async () => {
      root.render(
        <SupportLabelExtractionControls
          applicationId={applicationId}
          endpoints={options}
        />,
      );
    });
  await render(endpoints);
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return {
    container,
    render,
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

describe("support label extraction controls", () => {
  it("shows the empty state and sends bounded, exact queue intent", async () => {
    const empty = await mount([]);
    expect(empty.container.textContent).toContain("No eligible Chatwoot inbox");
    await dispose?.();
    dispose = undefined;

    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          id: crypto.randomUUID(),
          applicationId,
          capability: "support.product_signals.extract_labels",
          input: command.input,
        },
      }),
    }));
    const t = await mount();
    await t.submit();
    const command = submitLanternCommand.mock.calls[0]![0];
    expect(command).toMatchObject({
      type: "support_product_signal.extraction.queue",
      applicationId,
      input: { endpointId: endpoint.id, limit: 10 },
    });
    expect(t.container.textContent).toContain(
      "Maximum label candidates (1–25)",
    );
    expect(command.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(t.container.textContent).toContain("not completed extraction");
    expect(
      t.container.querySelector<HTMLButtonElement>("button[type=submit]")!
        .disabled,
    ).toBe(true);
  });

  it("retains original intent after ambiguity and a lost endpoint option", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("network lost"));
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          id: crypto.randomUUID(),
          applicationId,
          capability: "support.product_signals.extract_labels",
          input: command.input,
        },
      }),
    }));
    const t = await mount();
    await t.submit();
    const first = submitLanternCommand.mock.calls[0]![0];
    expect(t.container.textContent).toContain("Retry same request");
    await t.render([]);
    expect(t.container.textContent).toContain("currently unavailable");
    await t.submit();
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(first);
    expect(t.container.textContent).toContain("not completed extraction");
  });

  it("keeps the original request after malformed or mismatched acknowledgements", async () => {
    const wrongResults = [
      { id: crypto.randomUUID() },
      {
        id: crypto.randomUUID(),
        applicationId: "44444444-4444-4444-8444-444444444444",
        capability: "support.product_signals.extract_labels",
        input: { endpointId: endpoint.id, limit: 10 },
      },
      {
        id: crypto.randomUUID(),
        applicationId,
        capability: "other.capability",
        input: { endpointId: endpoint.id, limit: 10 },
      },
      {
        id: crypto.randomUUID(),
        applicationId,
        capability: "support.product_signals.extract_labels",
        input: { endpointId: endpoint.id, limit: 9 },
      },
    ];
    for (const result of wrongResults) {
      submitLanternCommand.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ result }),
      });
    }
    const t = await mount();
    await t.submit();
    const first = submitLanternCommand.mock.calls[0]![0];
    for (let attempt = 1; attempt <= wrongResults.length; attempt += 1) {
      expect(t.container.textContent).toContain("outcome not confirmed");
      await t.submit();
      expect(submitLanternCommand.mock.calls[attempt]![0]).toEqual(first);
    }
  });

  it("blocks same-tick duplicate submits while the original response is pending", async () => {
    let resolveResponse: ((value: unknown) => void) | undefined;
    submitLanternCommand.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveResponse = resolve;
      }),
    );
    const t = await mount();
    await t.submit();
    const first = submitLanternCommand.mock.calls[0]![0];
    await t.submit();
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    await act(async () => {
      resolveResponse?.({
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            id: crypto.randomUUID(),
            applicationId,
            capability: "support.product_signals.extract_labels",
            input: first.input,
          },
        }),
      });
    });
    expect(t.container.textContent).toContain("not completed extraction");
  });
});
