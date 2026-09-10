/// <reference lib="dom" />

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { GooglePlayReleaseLifecycleForm } from "../src/components/GooglePlayReleaseLifecycleForm.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const props = {
  applicationId: "11111111-1111-4111-8111-111111111111",
  connectionId: "22222222-2222-4222-8222-222222222222",
  promotionActionId: "33333333-3333-4333-8333-333333333333",
  promotionRequestSha256: "a".repeat(64),
  lifecycleState: "in_review",
  testerVisible: false,
};

describe("GooglePlayReleaseLifecycleForm", () => {
  beforeEach(() => {
    refresh.mockReset();
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => document.body.replaceChildren());

  it("queues exact source-bound observation and retains idempotency on retry", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayReleaseLifecycleForm {...props} />);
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
      expect(container.textContent).toContain("observation queued"),
    );

    const [first, second] = vi.mocked(submitLanternCommand).mock.calls;
    expect(first?.[0]).toMatchObject({
      type: "google_play_release_lifecycle.observe",
      applicationId: props.applicationId,
      input: {
        connectionId: props.connectionId,
        promotionActionId: props.promotionActionId,
        promotionRequestSha256: props.promotionRequestSha256,
        requestId: expect.any(String),
      },
    });
    expect(second?.[0]).toEqual(first?.[0]);
    expect(second?.[1]).toBe(first?.[1]);
    expect(refresh).toHaveBeenCalledOnce();
    root.unmount();
  });

  it("does not equate in-review state with tester visibility", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayReleaseLifecycleForm {...props} />);
    await vi.waitFor(() =>
      expect(container.textContent).toContain("does not yet prove"),
    );
    expect(container.textContent).toContain("in_review");
    root.unmount();
  });

  it("shows confirmed tester visibility only for a published observation", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(
      <GooglePlayReleaseLifecycleForm
        {...props}
        lifecycleState="published"
        testerVisible
      />,
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("published to the testing track"),
    );
    root.unmount();
  });

  it("surfaces provider response text and permits an explicit retry", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(
        new Response("provider denied request", { status: 403 }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayReleaseLifecycleForm {...props} />);
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    const button = container.querySelector("button")!;
    button.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("provider denied request"),
    );
    button.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("observation queued"),
    );
    expect(submitLanternCommand).toHaveBeenCalledTimes(2);
    root.unmount();
  });

  it("uses the status fallback for an empty failure response", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response("", { status: 503 }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayReleaseLifecycleForm {...props} />);
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    container.querySelector("button")!.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Lantern returned 503"),
    );
    root.unmount();
  });

  it("does not submit a second observation while one is in flight", async () => {
    let resolve!: (response: Response) => void;
    vi.mocked(submitLanternCommand).mockReturnValue(
      new Promise<Response>((done) => {
        resolve = done;
      }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayReleaseLifecycleForm {...props} />);
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    const button = container.querySelector("button")!;
    button.click();
    button.click();
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    resolve(new Response("{}", { status: 200 }));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("observation queued"),
    );
    root.unmount();
  });

  it("renders an explicit not-observed state when no evidence exists", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const { lifecycleState: _state, ...withoutState } = props;
    root.render(<GooglePlayReleaseLifecycleForm {...withoutState} />);
    await vi.waitFor(() =>
      expect(container.textContent).toContain("not observed"),
    );
    root.unmount();
  });

  it("sanitizes a non-Error rejection into a stable operator message", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue("provider secret");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    root.render(<GooglePlayReleaseLifecycleForm {...props} />);
    await vi.waitFor(() =>
      expect(container.querySelector("button")).not.toBeNull(),
    );
    container.querySelector("button")!.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Observation failed"),
    );
    expect(container.textContent).not.toContain("provider secret");
    root.unmount();
  });
});
