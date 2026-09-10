/// <reference lib="dom" />

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { GooglePlayOpenTestingPromotionForm } from "../src/components/GooglePlayOpenTestingPromotionForm.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const props = {
  applicationId: "11111111-1111-4111-8111-111111111111",
  campaignId: "22222222-2222-4222-8222-222222222222",
  artifactId: "33333333-3333-4333-8333-333333333333",
  connectionId: "44444444-4444-4444-8444-444444444444",
  locale: "en-US",
  track: "beta",
};

describe("GooglePlayOpenTestingPromotionForm", () => {
  beforeEach(() => {
    refresh.mockReset();
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => document.body.replaceChildren());

  it("binds exact release notes and retains idempotency across retry", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayOpenTestingPromotionForm {...props} />);
    await vi.waitFor(() =>
      expect(container.querySelector("textarea")).not.toBeNull(),
    );
    const textarea = container.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    setter.call(textarea, "Improved reminders and reliability.");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    const button = container.querySelector("button")!;
    await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    button.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("connection closed"),
    );
    button.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("awaiting approval"),
    );

    const [first, second] = vi.mocked(submitLanternCommand).mock.calls;
    expect(first?.[0]).toMatchObject({
      type: "google_play_open_testing.propose",
      applicationId: props.applicationId,
      input: {
        connectionId: props.connectionId,
        campaignId: props.campaignId,
        artifactId: props.artifactId,
        releaseNotes: [
          {
            language: "en-US",
            text: "Improved reminders and reliability.",
          },
        ],
        allowInReviewReplacement: false,
        requestId: expect.any(String),
      },
    });
    expect(second?.[0]).toEqual(first?.[0]);
    expect(second?.[1]).toBe(first?.[1]);
    expect(refresh).toHaveBeenCalledOnce();
    root.unmount();
  });

  it("keeps submission disabled until user-facing notes are supplied", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayOpenTestingPromotionForm {...props} />);
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    expect(container.querySelector("button")!.hasAttribute("disabled")).toBe(
      true,
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    root.unmount();
  });
});
