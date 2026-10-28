import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  operatorLoginPath,
  requireOperatorUser,
} from "../src/operator-auth.js";

const { auth, headers, redirect, warn } = vi.hoisted(() => ({
  auth: vi.fn(),
  headers: vi.fn(() => new Headers()),
  redirect: vi.fn((path: string): never => {
    throw new Error(`redirect:${path}`);
  }),
  warn: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("payload", () => ({
  getPayload: vi.fn(async () => ({ auth })),
}));
vi.mock("../payload.config.ts", () => ({ default: {} }));
vi.mock("@lantern/observability", () => ({
  createLogger: vi.fn(() => ({ warn })),
  parseLogLevel: vi.fn(() => "info"),
}));

beforeEach(() => {
  auth.mockReset();
  headers.mockReset();
  headers.mockReturnValue(new Headers());
  redirect.mockClear();
  warn.mockClear();
});

describe("operatorLoginPath", () => {
  it("returns operator requested path after Payload login", () => {
    expect(operatorLoginPath("/approvals")).toBe(
      "/admin/login?redirect=%2Fapprovals&reason=sign-in-required",
    );
  });

  it("encodes dynamic path content instead of creating login query fields", () => {
    expect(operatorLoginPath("/applications/app-1?tab=setup")).toBe(
      "/admin/login?redirect=%2Fapplications%2Fapp-1%3Ftab%3Dsetup&reason=sign-in-required",
    );
  });
});

describe("requireOperatorUser", () => {
  it("preserves the exact nested page and query when a parent layout requires auth", async () => {
    headers.mockReturnValue(
      new Headers({
        "x-lantern-operator-return-path":
          "/applications/app-1/learning?experiment=exp-1&cursor=a%2Fb",
      }),
    );
    auth.mockResolvedValue({ user: null });
    await expect(requireOperatorUser("/applications/app-1")).rejects.toThrow(
      "redirect:/admin/login?redirect=%2Fapplications%2Fapp-1%2Flearning%3Fexperiment%3Dexp-1%26cursor%3Da%252Fb&reason=sign-in-required",
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("exp-1");
  });
  it("falls back to its known local destination for a malformed return header", async () => {
    headers.mockReturnValue(
      new Headers({ "x-lantern-operator-return-path": "//external.example" }),
    );
    auth.mockResolvedValue({ user: null });
    await expect(requireOperatorUser("/agents")).rejects.toThrow(
      "redirect:/admin/login?redirect=%2Fagents&reason=sign-in-required",
    );
  });
  it("returns normalized identity and passes the original headers to Payload unchanged", async () => {
    const requestHeaders = new Headers({
      cookie: "payload-session=keep-private",
      origin: "https://operator.example.test",
      "sec-fetch-site": "same-origin",
      "x-request-id": "11111111-1111-4111-8111-111111111111",
    });
    headers.mockReturnValue(requestHeaders);
    auth.mockResolvedValue({ user: { id: 42 } });

    await expect(requireOperatorUser("/agents")).resolves.toEqual({ id: "42" });

    expect(auth).toHaveBeenCalledWith({ headers: requestHeaders });
    expect(auth.mock.calls[0]?.[0].headers).toBe(requestHeaders);
    expect(requestHeaders.get("origin")).toBe("https://operator.example.test");
    expect(requestHeaders.get("sec-fetch-site")).toBe("same-origin");
    expect(redirect).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    "11111111-1111-4111-8111-111111111111",
    "0123456789abcdef0123456789abcdef",
  ])(
    "logs an allowlisted denial and preserves the redirect (%s)",
    async (requestId) => {
      const requestHeaders = new Headers({
        cookie: "payload-session=do-not-log-cookie",
        origin: "https://origin.example.test/private?token=do-not-log-origin",
        "sec-fetch-site": "cross-site",
        "x-request-id": requestId,
      });
      headers.mockReturnValue(requestHeaders);
      auth.mockResolvedValue({ user: null });
      const nextPath = "/agents/researcher?token=do-not-log-next-path";
      const redirectPath =
        "/admin/login?redirect=%2Fagents%2Fresearcher%3Ftoken%3Ddo-not-log-next-path&reason=sign-in-required";

      await expect(requireOperatorUser(nextPath)).rejects.toThrow(
        `redirect:${redirectPath}`,
      );

      expect(auth).toHaveBeenCalledWith({ headers: requestHeaders });
      expect(auth.mock.calls[0]?.[0].headers).toBe(requestHeaders);
      expect(redirect).toHaveBeenCalledWith(redirectPath);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        {
          eventType: "cms.operator.authentication_denied",
          reason: "authentication_user_missing",
          hasCookie: true,
          hasOrigin: true,
          fetchSite: "cross-site",
          requestId,
        },
        "Operator authentication denied",
      );

      const logged = JSON.stringify(warn.mock.calls);
      for (const secret of [
        "do-not-log-cookie",
        "origin.example.test",
        "do-not-log-origin",
        "do-not-log-next-path",
      ]) {
        expect(logged).not.toContain(secret);
      }
    },
  );

  it("maps hostile metadata to fixed values and omits an invalid request ID", async () => {
    const requestHeaders = new Headers({
      cookie: "secret-cookie-value",
      origin: "https://secret-origin.example.test/?secret=origin-value",
      "sec-fetch-site": "same-origin; secret-fetch-value",
      "x-request-id": "request-id=secret-request-value",
    });
    headers.mockReturnValue(requestHeaders);
    auth.mockResolvedValue({ user: null });

    await expect(requireOperatorUser("/secret-next-path")).rejects.toThrow(
      "redirect:",
    );

    expect(warn).toHaveBeenCalledWith(
      {
        eventType: "cms.operator.authentication_denied",
        reason: "authentication_user_missing",
        hasCookie: true,
        hasOrigin: true,
        fetchSite: "unknown",
      },
      "Operator authentication denied",
    );
    const logged = JSON.stringify(warn.mock.calls);
    for (const secret of [
      "secret-cookie-value",
      "secret-origin.example.test",
      "origin-value",
      "secret-fetch-value",
      "secret-request-value",
      "secret-next-path",
    ]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("records absent cookie and origin only as false booleans", async () => {
    auth.mockResolvedValue({ user: null });

    await expect(requireOperatorUser("/agents")).rejects.toThrow("redirect:");

    expect(warn).toHaveBeenCalledWith(
      {
        eventType: "cms.operator.authentication_denied",
        reason: "authentication_user_missing",
        hasCookie: false,
        hasOrigin: false,
        fetchSite: "unknown",
      },
      "Operator authentication denied",
    );
  });

  it("propagates Payload auth failures without logging a denial", async () => {
    const failure = new Error("sensitive-payload-auth-error");
    auth.mockRejectedValue(failure);

    await expect(requireOperatorUser("/agents")).rejects.toBe(failure);

    expect(warn).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});
