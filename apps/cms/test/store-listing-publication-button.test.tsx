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
});
