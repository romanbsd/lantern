import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LanternDatabase } from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";

const mocks = vi.hoisted(() => ({
  betterAuth: vi.fn(),
  drizzleAdapter: vi.fn(),
  toNodeHandler: vi.fn(),
}));

vi.mock("better-auth", () => ({ betterAuth: mocks.betterAuth }));
vi.mock("better-auth/adapters/drizzle", () => ({
  drizzleAdapter: mocks.drizzleAdapter,
}));
vi.mock("better-auth/node", () => ({ toNodeHandler: mocks.toNodeHandler }));

import {
  createAuth,
  createAuthHandler,
  type LanternAuth,
} from "../src/auth.js";

describe("authentication integration", () => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as LanternLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.drizzleAdapter.mockReturnValue("database-adapter");
    mocks.betterAuth.mockImplementation((options) => ({ options }));
  });

  it("delegates passwords and sessions to Better Auth with safe defaults", () => {
    const db = {} as LanternDatabase;
    const auth = createAuth(db, {
      secret: "a-secure-development-secret-32-chars",
      baseUrl: "https://lantern.example.com",
      trustedOrigins: ["https://lantern.example.com"],
      signupEnabled: false,
      logger,
    });

    expect(mocks.drizzleAdapter).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ provider: "pg" }),
    );
    expect(mocks.betterAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: "https://lantern.example.com",
        trustedOrigins: ["https://lantern.example.com"],
        database: "database-adapter",
        emailAndPassword: expect.objectContaining({
          enabled: true,
          disableSignUp: true,
        }),
        rateLimit: { enabled: true, window: 60, max: 10 },
      }),
    );
    expect(auth).toEqual(
      expect.objectContaining({ options: expect.anything() }),
    );
  });

  it("does not forward arbitrary Better Auth arguments into logs", () => {
    createAuth({} as LanternDatabase, {
      secret: "a-secure-development-secret-32-chars",
      baseUrl: "https://lantern.example.com",
      trustedOrigins: ["https://lantern.example.com"],
      signupEnabled: false,
      logger,
    });
    const options = mocks.betterAuth.mock.calls[0]?.[0] as {
      logger: {
        log(level: "error", message: string, ...args: unknown[]): void;
      };
    };
    options.logger.log(
      "error",
      "Authentication failed",
      "session=secret",
      { password: "secret" },
      new Error("database unavailable"),
    );

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        argumentCount: 3,
        argumentTypes: ["string", "object", "Error"],
        errors: [expect.objectContaining({ message: "database unavailable" })],
      }),
      "Authentication failed",
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(
      "session=secret",
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(
      '"password":"secret"',
    );
  });

  it("forwards rejected Better Auth handlers to Express error handling", async () => {
    const failure = new Error("auth handler failed");
    mocks.toNodeHandler.mockReturnValue(async () => Promise.reject(failure));
    const next = vi.fn() as NextFunction;
    const handler = createAuthHandler({} as LanternAuth);

    handler({} as Request, {} as Response, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(failure));
  });
});
