import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const email = vi.fn();
  const signOut = vi.fn();
  return {
    email,
    signOut,
    createAuthClient: vi.fn(() => ({ signIn: { email }, signOut })),
  };
});

vi.mock("better-auth/react", () => ({
  createAuthClient: mocks.createAuthClient,
}));

import { signInWithEmail, signOutOperator } from "../src/auth.js";

describe("operator auth client", () => {
  beforeEach(() => {
    mocks.email.mockReset();
    mocks.signOut.mockReset();
  });

  it("signs in and signs out through Better Auth", async () => {
    mocks.email.mockResolvedValue({ data: { session: "opaque" } });
    mocks.signOut.mockResolvedValue(undefined);
    await expect(
      signInWithEmail("operator@example.com", "password"),
    ).resolves.toBeUndefined();
    expect(mocks.email).toHaveBeenCalledWith({
      email: "operator@example.com",
      password: "password",
    });
    await signOutOperator();
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it.each([
    [{ error: "locked" }, "locked"],
    [{ error: { message: "invalid credentials" } }, "invalid credentials"],
    [{ error: {} }, "Sign in failed."],
    [{ data: null }, "Sign in did not return a session."],
  ])("rejects unsuccessful sign-in result %#", async (result, message) => {
    mocks.email.mockResolvedValue(result);
    await expect(
      signInWithEmail("operator@example.com", "bad"),
    ).rejects.toThrow(message);
  });
});
