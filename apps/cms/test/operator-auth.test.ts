import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  operatorLoginPath,
  requireOperatorUser,
} from "../src/operator-auth.js";

const { auth, redirect } = vi.hoisted(() => ({
  auth: vi.fn(),
  redirect: vi.fn((path: string): never => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: vi.fn(() => new Headers()) }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("payload", () => ({
  getPayload: vi.fn(async () => ({ auth })),
}));
vi.mock("../payload.config.ts", () => ({ default: {} }));

beforeEach(() => {
  auth.mockReset();
  redirect.mockClear();
});

describe("operatorLoginPath", () => {
  it("returns the operator to the requested path after Payload login", () => {
    expect(operatorLoginPath("/approvals")).toBe(
      "/admin/login?redirect=%2Fapprovals",
    );
  });

  it("encodes dynamic path content instead of creating login query fields", () => {
    expect(operatorLoginPath("/applications/app-1?tab=setup")).toBe(
      "/admin/login?redirect=%2Fapplications%2Fapp-1%3Ftab%3Dsetup",
    );
  });

  it("returns a normalized operator identity for an authenticated session", async () => {
    auth.mockResolvedValue({ user: { id: 42 } });

    await expect(requireOperatorUser("/agents")).resolves.toEqual({ id: "42" });
    expect(redirect).not.toHaveBeenCalled();
  });

  it("redirects an unauthenticated request back to its operator path", async () => {
    auth.mockResolvedValue({ user: null });

    await expect(requireOperatorUser("/agents/researcher")).rejects.toThrow(
      "redirect:/admin/login?redirect=%2Fagents%2Fresearcher",
    );
    expect(redirect).toHaveBeenCalledWith(
      "/admin/login?redirect=%2Fagents%2Fresearcher",
    );
  });
});
