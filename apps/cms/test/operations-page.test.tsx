/// <reference lib="dom" />
// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperationsRefresh } from "../src/components/OperationsRefresh.js";

const { auth, read, refresh } = vi.hoisted(() => ({
  auth: vi.fn(),
  read: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: auth }));
vi.mock("../src/operations-health.js", () => ({ readOperationsHealth: read }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
import OperationsPage from "../src/app/(operator)/operations/page.js";

describe("operations page", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue({ id: "staff" });
  });

  it("authenticates before probing and denies customers/anonymous readers", async () => {
    auth.mockRejectedValue(new Error("redirect_to_staff_login"));
    await expect(OperationsPage()).rejects.toThrow("redirect_to_staff_login");
    expect(read).not.toHaveBeenCalled();
    expect(auth).toHaveBeenCalledWith("/operations");
  });

  it("shows failures honestly, queue depth, fresh time and existing recovery paths", async () => {
    read.mockResolvedValue([
      {
        key: "server",
        status: "unavailable",
        reason: "unreachable",
        queueDepth: null,
      },
      { key: "worker", status: "ready", reason: "ok", queueDepth: 2 },
    ]);
    const html = renderToStaticMarkup(await OperationsPage());
    expect(html).toContain("Unavailable");
    expect(html).toContain("Did not respond");
    expect(html).toContain("./scripts/docker-local.sh logs server");
    // Only the failed probe gets a next step.
    expect(html.match(/Next: pause affected applications/g)).toHaveLength(1);
    expect(html).toMatch(/<time dateTime="[^"]+Z">[^<]+ UTC<\/time>/);
    expect(html).toContain("Queue depth: 2");
    expect(html).toContain("old timestamp is stale");
    for (const href of ["/agents", "/applications", "/approvals"])
      expect(html).toContain(`href="${href}"`);
    expect(html).toContain("no permanent AI bug-fixer");
    expect(html).toContain("must never be replayed blindly");
    expect(html).not.toContain("http://runwisp");
  });

  it("refreshes only visible tabs, supports manual refresh and cleans up its timer", async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => root.render(<OperationsRefresh />));
      await act(async () => vi.advanceTimersByTime(15_000));
      expect(refresh).toHaveBeenCalledTimes(1);
      visibility = "hidden";
      await act(async () => vi.advanceTimersByTime(30_000));
      expect(refresh).toHaveBeenCalledTimes(1);
      await act(async () => container.querySelector("button")!.click());
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
    }
    await act(async () => vi.advanceTimersByTime(30_000));
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
