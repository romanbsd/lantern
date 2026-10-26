import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import RunPage from "../src/app/(operator)/applications/[applicationId]/runs/[runId]/page.js";

const { get, requireOperatorUser, notFound } = vi.hoisted(() => ({
  get: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("next/navigation", () => ({ notFound }));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternRunStore: () => ({ get }),
}));

const applicationId = "22222222-2222-4222-8222-222222222222";
const otherApplicationId = "11111111-1111-4111-8111-111111111111";
const runId = "55555555-5555-4555-8555-555555555555";

afterEach(() => vi.clearAllMocks());

describe("staff run status page", () => {
  it("shows a bounded failure code without leaking provider error text", async () => {
    get.mockResolvedValueOnce({
      id: runId,
      role: "researcher",
      capability: "marketing.research",
      status: "failed",
      createdAt: "2026-10-26T00:00:00.000Z",
      completedAt: "2026-10-26T00:01:00.000Z",
      error: { code: "provider.rate_limited", message: "secret provider text" },
    });
    const html = renderToStaticMarkup(
      await RunPage({ params: Promise.resolve({ applicationId, runId }) }),
    );
    expect(html).toContain("provider.rate_limited");
    expect(html).not.toContain("secret provider text");
  });
  it("authenticates, reads only the requested application and escapes the result", async () => {
    get.mockResolvedValueOnce({
      id: runId,
      role: "researcher",
      capability: "marketing.research",
      status: "completed",
      createdAt: "2026-10-26T00:00:00.000Z",
      completedAt: "2026-10-26T00:01:00.000Z",
      output: { summary: "Finding <script>alert(1)</script>" },
    });
    const html = renderToStaticMarkup(
      await RunPage({ params: Promise.resolve({ applicationId, runId }) }),
    );
    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/runs/${runId}`,
    );
    expect(get).toHaveBeenCalledWith(applicationId, runId);
    expect(html).toContain("completed");
    expect(html).toContain("Finding &lt;script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("never falls back to a cross-application run lookup", async () => {
    get.mockResolvedValueOnce(null);
    await expect(
      RunPage({
        params: Promise.resolve({ applicationId: otherApplicationId, runId }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(get).toHaveBeenCalledWith(otherApplicationId, runId);
    expect(get).not.toHaveBeenCalledWith(applicationId, runId);
  });

  it("rejects malformed identifiers before the database read", async () => {
    await expect(
      RunPage({
        params: Promise.resolve({ applicationId, runId: "not-a-uuid" }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(get).not.toHaveBeenCalled();
  });
});
