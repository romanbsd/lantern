import type { Request } from "express";
import { describe, expect, it, vi } from "vitest";
import { resolveSession, type LanternAuth } from "../src/auth.js";

describe("resolveSession", () => {
  it("forwards request headers and maps only the session identity contract", async () => {
    const getSession = vi.fn().mockResolvedValue({
      session: { id: "session-1", userId: "user-1", token: "not-exposed" },
      user: {
        id: "user-1",
        email: "operator@example.com",
        name: "Operator",
        image: "not-exposed",
      },
    });
    const auth = { api: { getSession } } as unknown as LanternAuth;
    const request = {
      headers: {
        cookie: "session=opaque",
        "x-forwarded-for": ["127.0.0.1", "127.0.0.2"],
        "x-undefined": undefined,
      },
    } as Request;

    await expect(resolveSession(auth, request)).resolves.toEqual({
      session: { id: "session-1", userId: "user-1" },
      user: {
        id: "user-1",
        email: "operator@example.com",
        name: "Operator",
      },
    });
    const headers = getSession.mock.calls[0]?.[0].headers as Headers;
    expect(headers.get("cookie")).toBe("session=opaque");
    expect(headers.get("x-forwarded-for")).toContain("127.0.0.1");
  });

  it("returns null when Better Auth has no session", async () => {
    const auth = {
      api: { getSession: vi.fn().mockResolvedValue(null) },
    } as unknown as LanternAuth;
    await expect(
      resolveSession(auth, { headers: {} } as Request),
    ).resolves.toBeNull();
  });
});
