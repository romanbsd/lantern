import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accountActivityPath,
  accountRequest,
  accountResearchPath,
  accountRunCancelPath,
  accountRunPath,
  accountUsagePath,
  authRequest,
} from "../src/account-client.js";

afterEach(() => vi.unstubAllGlobals());

describe("same-origin account client", () => {
  it("builds selected-application activity and safe lifecycle endpoints", () => {
    const applicationId = "app/id";
    const runId = "run/id";
    expect(accountActivityPath(applicationId)).toBe(
      "/api/account/applications/app%2Fid/activity",
    );
    expect(accountUsagePath(applicationId)).toBe(
      "/api/account/usage?applicationId=app%2Fid",
    );
    expect(accountResearchPath(applicationId)).toBe(
      "/api/account/applications/app%2Fid/research",
    );
    expect(accountRunPath(applicationId, runId)).toBe(
      "/api/account/applications/app%2Fid/runs/run%2Fid",
    );
    expect(accountRunCancelPath(applicationId, runId)).toBe(
      "/api/account/applications/app%2Fid/runs/run%2Fid/cancel",
    );
  });
  it("sends cookies and the exact owner-neutral create request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const input = {
      requestId: "11111111-1111-4111-8111-111111111111",
      name: "My app",
      productSummary: "A private summary",
    };

    await expect(
      accountRequest("/api/account/applications", "POST", input),
    ).resolves.toMatchObject({ ok: true, status: 200 });
    expect(fetchMock).toHaveBeenCalledWith("/api/account/applications", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
  });

  it("does not mistake an unauthenticated null session for a signed-in account", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(null));
    vi.stubGlobal("fetch", fetchMock);
    await expect(authRequest("get-session")).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/get-session", {
      method: "GET",
      credentials: "include",
    });
  });
});
