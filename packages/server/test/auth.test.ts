import type { Request } from "express";
import { describe, expect, it, vi } from "vitest";
import {
  resolveOperatorSession,
  resolveSession,
  type LanternAuth,
} from "../src/auth.js";

const options = { emailAndPassword: { requireEmailVerification: false } };

describe("resolveSession", () => {
  it("refuses previously issued unverified sessions when verification becomes required", async () => {
    const getSession = vi.fn().mockResolvedValue({
      session: { id: "old-session", userId: "owner" },
      user: {
        id: "owner",
        email: "owner@example.test",
        name: "Owner",
        emailVerified: false,
      },
    });
    const auth = {
      options: { emailAndPassword: { requireEmailVerification: true } },
      api: { getSession },
    } as unknown as LanternAuth;
    const request = { headers: {} } as Request;
    const grants = { hasGrant: vi.fn().mockResolvedValue(true) };
    await expect(
      resolveOperatorSession(auth, request, grants),
    ).resolves.toBeNull();
    expect(grants.hasGrant).not.toHaveBeenCalled();
    getSession.mockResolvedValue({
      session: { id: "verified-session", userId: "owner" },
      user: {
        id: "owner",
        email: "owner@example.test",
        name: "Owner",
        emailVerified: true,
      },
    });
    await expect(resolveSession(auth, request)).resolves.toMatchObject({
      user: { id: "owner" },
    });
  });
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
    const auth = { options, api: { getSession } } as unknown as LanternAuth;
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
      options,
      api: { getSession: vi.fn().mockResolvedValue(null) },
    } as unknown as LanternAuth;
    await expect(
      resolveSession(auth, { headers: {} } as Request),
    ).resolves.toBeNull();
  });
});
describe("resolveOperatorSession", () => {
  it("reads the current database grant on every request and preserves raw identity", async () => {
    const getSession = vi.fn().mockResolvedValue({
      session: { id: "session-1", userId: "opaque/auth-user" },
      user: {
        id: "opaque/auth-user",
        email: "user@example.com",
        name: "User",
        role: "admin",
      },
    });
    const hasGrant = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const auth = { options, api: { getSession } } as unknown as LanternAuth;
    const request = { headers: { cookie: "session=opaque" } } as Request;
    await expect(
      resolveOperatorSession(auth, request, hasGrant),
    ).resolves.toMatchObject({ user: { id: "opaque/auth-user" } });
    await expect(
      resolveOperatorSession(auth, request, hasGrant),
    ).resolves.toBeNull();
    expect(hasGrant).toHaveBeenCalledTimes(2);
    expect(hasGrant).toHaveBeenNthCalledWith(2, "opaque/auth-user");
  });

  it("fails closed when the grant store fails", async () => {
    const auth = {
      options,
      api: {
        getSession: vi.fn().mockResolvedValue({
          session: { id: "session-1", userId: "opaque-user" },
          user: { id: "opaque-user", email: "user@example.com", name: "User" },
        }),
      },
    } as unknown as LanternAuth;
    await expect(
      resolveOperatorSession(auth, { headers: {} } as Request, async () => {
        throw new Error("database unavailable");
      }),
    ).rejects.toThrow("database unavailable");
  });
});
