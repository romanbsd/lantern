import express from "express";
import request from "supertest";
import { createDatabaseClient } from "@lantern/db";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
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
  accountAuthCapabilities,
  type LanternAuth,
} from "../src/auth.js";

describe("authentication integration", () => {
  const database = createDatabaseClient("postgres://localhost/lantern_test");
  const { db } = database;
  afterAll(() => database.close());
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

  it("opens registration only with verification and delegates recovery and transaction safety", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const auth = createAuth(db, {
      secret: "a-secure-development-secret-32-chars",
      baseUrl: "https://lantern.example.com",
      trustedOrigins: ["https://lantern.example.com"],
      signupEnabled: true,
      email: { send },
      logger,
    });
    expect(mocks.drizzleAdapter).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ transaction: true }),
    );
    expect(auth.options).toMatchObject({
      emailAndPassword: {
        requireEmailVerification: true,
        disableSignUp: false,
        revokeSessionsOnPasswordReset: true,
      },
      emailVerification: {
        sendOnSignUp: true,
        autoSignInAfterVerification: false,
      },
      user: { deleteUser: { enabled: false } },
      advanced: { disableOriginCheck: false, disableCSRFCheck: false },
    });
    expect(accountAuthCapabilities(auth)).toEqual({
      schemaVersion: "1.0.0",
      registrationEnabled: true,
      emailVerificationRequired: true,
      passwordRecoveryEnabled: true,
    });
    type MailInput = { user: { id: string; email: string }; url: string };
    const options = mocks.betterAuth.mock.calls[0]?.[0] as {
      emailVerification: {
        sendVerificationEmail(input: MailInput): Promise<void>;
      };
      emailAndPassword: { sendResetPassword(input: MailInput): Promise<void> };
      advanced: { backgroundTasks: { handler(task: Promise<unknown>): void } };
    };
    const input = {
      user: { id: "owner", email: "owner@example.test" },
      url: "https://lantern.example.com/api/auth/verify-email?token=private",
      token: "private",
    };
    await options.emailVerification.sendVerificationEmail(input);
    await options.emailAndPassword.sendResetPassword(input);
    expect(send).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ purpose: "password_reset" }),
    );
    expect(send).toHaveBeenCalledWith({
      purpose: "verification",
      userId: "owner",
      to: "owner@example.test",
      url: input.url,
    });
    options.advanced.backgroundTasks.handler(
      Promise.reject(new Error("private-token-and-email")),
    );
    await Promise.resolve();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "auth.background_failed" }),
      expect.any(String),
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(
      "private-token-and-email",
    );
  });

  it("refuses public signup without a mail sender before creating an auth runtime", () => {
    expect(() =>
      createAuth(db, {
        secret: "a-secure-development-secret-32-chars",
        baseUrl: "https://lantern.example.com",
        trustedOrigins: [],
        signupEnabled: true,
        logger,
      }),
    ).toThrow("requires authentication email");
    expect(mocks.betterAuth).not.toHaveBeenCalled();
  });

  it("delegates passwords and sessions to Better Auth with safe defaults", () => {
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
    createAuth(db, {
      secret: "a-secure-development-secret-32-chars",
      baseUrl: "https://lantern.example.com",
      trustedOrigins: ["https://lantern.example.com"],
      signupEnabled: false,
      logger,
    });
    const options = mocks.betterAuth.mock.calls[0]?.[0] as {
      logger: {
        log(level: "error" | "info", message: string, ...args: unknown[]): void;
      };
    };
    options.logger.log(
      "error",
      "Authentication failed",
      "session=secret",
      { password: "secret" },
      new Error("database unavailable"),
    );
    options.logger.log(
      "info",
      "Sign-up attempt existing email: private-owner@example.test",
    );
    options.logger.log(
      "info",
      "token=private-reset-token",
      new Error("SMTP failure for private-owner@example.test"),
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "auth.framework_diagnostic" }),
      "Authentication framework diagnostic",
    );
    const diagnostics = JSON.stringify([
      vi.mocked(logger.error).mock.calls,
      vi.mocked(logger.info).mock.calls,
    ]);
    expect(diagnostics).not.toContain("private-owner@example.test");
    expect(diagnostics).not.toContain("private-reset-token");
    expect(diagnostics).not.toContain("database unavailable");

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        argumentCount: 3,
        argumentTypes: ["string", "object", "Error"],
        eventType: "auth.framework_diagnostic",
        errors: [
          expect.objectContaining({
            message: "Authentication framework error",
          }),
        ],
      }),
      "Authentication framework diagnostic",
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
    const next = vi.fn<(error: unknown) => void>();
    const handler = createAuthHandler({} as LanternAuth);

    const app = express();
    app.use((req, res) => {
      handler(req, res, (error: unknown) => {
        next(error);
        res.sendStatus(500);
      });
    });
    await request(app).get("/").expect(500);
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(failure));
  });
});
