/// <reference lib="dom" />

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { GooglePlayReleaseSubmissionButton } from "../src/components/GooglePlayReleaseSubmissionButton.js";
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
};

describe("GooglePlayReleaseSubmissionButton", () => {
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
    root.render(<GooglePlayReleaseSubmissionButton {...props} />);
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
      expect(container.textContent).toContain("awaiting approval"),
    );

    const [first, second] = vi.mocked(submitLanternCommand).mock.calls;
    expect(first?.[0]).toMatchObject({
      type: "google_play_release_submission.propose",
      applicationId: props.applicationId,
      input: {
        connectionId: props.connectionId,
        campaignId: props.campaignId,
        artifactId: props.artifactId,
        track: "internal",
        requestId: expect.any(String),
      },
    });
    expect(second?.[0]).toEqual(first?.[0]);
    expect(second?.[1]).toBe(first?.[1]);
    expect(refresh).toHaveBeenCalledOnce();
    expect(button.hasAttribute("disabled")).toBe(true);
    root.unmount();
  });

  it("surfaces a definitive refusal without refreshing or disabling retry", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response("Submission is not authorized", { status: 409 }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayReleaseSubmissionButton {...props} />);
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    const button = container.querySelector("button")!;
    button.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Submission is not authorized"),
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(button.hasAttribute("disabled")).toBe(false);
    root.unmount();
  });
});
