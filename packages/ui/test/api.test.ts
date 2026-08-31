import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiRequest, buildApiUrl, isApiError } from "../src/api.js";

afterEach(() => vi.restoreAllMocks());

describe("apiRequest", () => {
  it("normalizes relative paths and sends credentialed JSON requests", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ ok: true }));
    await expect(apiRequest("api/session")).resolves.toEqual({ ok: true });
    expect(buildApiUrl("")).toBe("");
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/session",
      expect.objectContaining({ credentials: "include" }),
    );
    const headers = fetchSpy.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get("content-type")).toBe("application/json");
  });

  it("preserves caller headers and returns successful text bodies", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("ready", { status: 200 }));
    await expect(
      apiRequest("/healthz", {
        headers: { "Content-Type": "text/plain" },
      }),
    ).resolves.toBe("ready");
    const headers = fetchSpy.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get("content-type")).toBe("text/plain");
  });

  it("throws structured API errors without leaking arbitrary text as a code", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json(
          { error: "unauthorized", detail: "expired" },
          { status: 401 },
        ),
      )
      .mockResolvedValueOnce(new Response("proxy details", { status: 502 }));

    const jsonFailure = apiRequest("/api/session");
    await expect(jsonFailure).rejects.toMatchObject({
      status: 401,
      message: "unauthorized",
      details: { error: "unauthorized", detail: "expired" },
    });
    const textFailure = apiRequest("/api/session");
    await expect(textFailure).rejects.toMatchObject({
      status: 502,
      message: "request_failed",
      details: "proxy details",
    });
    expect(isApiError(new ApiError(400, "bad"))).toBe(true);
    expect(isApiError(new Error("bad"))).toBe(false);
  });
});
