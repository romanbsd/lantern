/// <reference lib="dom" />

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { StoreListingPublicationButton } from "../src/components/StoreListingPublicationButton.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

describe("StoreListingPublicationButton", () => {
  beforeEach(() => {
    refresh.mockReset();
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("retains one idempotency key across an ambiguous retry", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(
      <StoreListingPublicationButton
        applicationId="11111111-1111-4111-8111-111111111111"
        proposalId="22222222-2222-4222-8222-222222222222"
        connectionId="33333333-3333-4333-8333-333333333333"
        platform="apple_app_store"
      />,
    );
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    const button = container.querySelector("button")!;
    button.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("connection closed"),
    );
    button.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Sent to approvals inbox"),
    );

    expect(submitLanternCommand).toHaveBeenCalledTimes(2);
    const first = vi.mocked(submitLanternCommand).mock.calls[0]!;
    const second = vi.mocked(submitLanternCommand).mock.calls[1]!;
    expect(first[0]).toMatchObject({
      type: "aso_connect_publication.propose",
      input: {
        proposalId: "22222222-2222-4222-8222-222222222222",
        connectionId: "33333333-3333-4333-8333-333333333333",
      },
    });
    expect(second[0]).toEqual(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(refresh).toHaveBeenCalledOnce();
    root.unmount();
  });

  it("routes Google Play proposals through the Google publication command", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response("{}", { status: 200 }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(
      <StoreListingPublicationButton
        applicationId="11111111-1111-4111-8111-111111111111"
        proposalId="22222222-2222-4222-8222-222222222222"
        connectionId="33333333-3333-4333-8333-333333333333"
        platform="google_play"
      />,
    );
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    container.querySelector("button")!.click();
    await vi.waitFor(() => expect(submitLanternCommand).toHaveBeenCalledOnce());
    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "google_play_publication.propose",
        input: expect.objectContaining({
          proposalId: "22222222-2222-4222-8222-222222222222",
          connectionId: "33333333-3333-4333-8333-333333333333",
        }),
      }),
      expect.any(String),
    );
    root.unmount();
  });

  it("surfaces a definitive command rejection without refreshing", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Publication is disabled" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 409 }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(
      <StoreListingPublicationButton
        applicationId="11111111-1111-4111-8111-111111111111"
        proposalId="22222222-2222-4222-8222-222222222222"
        connectionId="33333333-3333-4333-8333-333333333333"
        platform="google_play"
      />,
    );
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    container.querySelector("button")!.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "Could not stage publication (403)",
      ),
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(container.querySelector("button")?.hasAttribute("disabled")).toBe(
      false,
    );
    container.querySelector("button")!.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Listing changed — refresh"),
    );
    expect(refresh).toHaveBeenCalledOnce();
    root.unmount();
  });
});
