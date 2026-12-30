import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabaseClient } from "@lantern/db";

import { createLogger, type LanternLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  startSmtpFixture,
  type SmtpFixtureMessage,
} from "../../../test-support/smtp-fixture.js";
import { createSmtpAuthEmailSender } from "../src/auth-email.js";
import { createAuth } from "../src/auth.js";
import { createApp } from "../src/app.js";

const databaseUrl = databaseUrlForTests();
const origin = "https://lantern-auth.test";
const oldPassword = "correct-horse-battery-staple";
const newPassword = "new-correct-horse-battery-staple";
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;

if (!databaseUrl) {
  describe.skip("authentication recovery PostgreSQL + SMTP boundary", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and a guarded test DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
} else {
  const schema = `lantern_auth_recovery_${randomBytes(5).toString("hex")}`;
  let setup: ReturnType<typeof postgres>;
  let database: ReturnType<typeof createDatabaseClient>;
  let smtp: Awaited<ReturnType<typeof startSmtpFixture>>;
  let emailSender: ReturnType<typeof createSmtpAuthEmailSender>;
  let app: ReturnType<typeof createApp>;
  let legacyApp: ReturnType<typeof createApp>;
  let fixtureReady = false;
  let nextClientIp = 1;

  function clientIp(): string {
    const octet = nextClientIp;
    nextClientIp += 1;
    if (octet > 254) throw new Error("Auth test client IP pool exhausted");
    return `192.0.2.${octet.toString()}`;
  }

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const migrations = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651989)");
    }

    const isolatedUrl = new URL(databaseUrl);
    isolatedUrl.searchParams.set("options", `-c search_path=${schema},public`);
    database = createDatabaseClient(isolatedUrl.toString());
    smtp = await startSmtpFixture();
    const logger = createLogger({
      service: "auth-recovery-test",
      level: "silent",
    });
    emailSender = createSmtpAuthEmailSender({
      smtpUrl: smtp.url,
      from: "accounts@lantern-auth.test",
      publicUrl: origin,
      nodeEnv: "test",
      logger,
    });
    const auth = createAuth(database.db, {
      secret: "integration-test-secret-with-at-least-32-characters",
      baseUrl: origin,
      trustedOrigins: [origin],
      signupEnabled: true,
      email: emailSender,
      logger,
    });
    app = createApp({ database, auth, trustedOrigins: [origin], logger });

    // This auth instance models sessions issued before the verification policy
    // was enabled. The current app must reject those still-unverified cookies.
    const legacyAuth = createAuth(database.db, {
      secret: "integration-test-secret-with-at-least-32-characters",
      baseUrl: origin,
      trustedOrigins: [origin],
      signupEnabled: false,
      logger,
    });
    legacyApp = createApp({
      database,
      auth: legacyAuth,
      trustedOrigins: [origin],
      logger,
    });
    fixtureReady = true;
  }, 60_000);

  afterAll(async () => {
    if (!fixtureReady) return;
    await emailSender.close();
    await smtp.close();
    await database.close();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end({ timeout: 5 });
  });

  describe("verified registration and recovery", () => {
    it("requires verification before workspace access, including for a previously issued unverified session", async () => {
      const address = emailAddress();
      const signup = await signupAt(app, address);
      expect(signup.status).toBe(200);
      expect(signup.headers["set-cookie"]).toBeUndefined();
      expect((await request(app).get("/api/account/workspace")).status).toBe(
        401,
      );

      const verificationMail = await waitForMail("verification", address);
      const verifyUrl = extractAuthUrl(verificationMail);
      expect(verifyUrl.pathname).toBe("/api/auth/verify-email");
      expect(
        (
          await request(app)
            .get(`${verifyUrl.pathname}${verifyUrl.search}`)
            .set("origin", origin)
            .set("x-forwarded-for", clientIp())
        ).status,
      ).toBe(302);

      const oldAddress = emailAddress();
      const oldSignup = await signupAt(app, oldAddress);
      expect(oldSignup.status).toBe(200);
      await waitForMail("verification", oldAddress);
      const oldCookie = await signIn(legacyApp, oldAddress, oldPassword);
      expect(oldCookie).toBeTruthy();
      expect(
        (
          await request(app)
            .get("/api/account/workspace")
            .set("cookie", oldCookie)
        ).status,
      ).toBe(401);

      const signedIn = await signIn(app, address, oldPassword);
      const workspace = await request(app)
        .post("/api/account/workspace")
        .set("origin", origin)
        .set("cookie", signedIn)
        .send({});
      expect(workspace.status).toBe(201);
      expect(workspace.body.workspace.companyId).toBeTruthy();
    });

    it("rejects untrusted origins and callback URLs without emitting mail", async () => {
      const initialMessages = smtp.messages.length;
      const badOrigin = await request(app)
        .post("/api/auth/sign-up/email")
        .set("origin", "https://attacker.example")
        .set("x-forwarded-for", clientIp())
        .send({
          name: "Origin attacker",
          email: emailAddress(),
          password: oldPassword,
        });
      expect(badOrigin.status).toBeGreaterThanOrEqual(400);

      const badCallback = await request(app)
        .post("/api/auth/sign-up/email")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({
          name: "Callback attacker",
          email: emailAddress(),
          password: oldPassword,
          callbackURL: "https://attacker.example/collect",
        });
      expect(badCallback.status).toBeGreaterThanOrEqual(400);
      expect(smtp.messages).toHaveLength(initialMessages);
    });

    it("keeps anonymous verification resend generic when real SMTP refuses an eligible recipient", async () => {
      const unverified = emailAddress();
      expect((await signupAt(app, unverified)).status).toBe(200);
      await waitForMail("verification", unverified);
      const verified = emailAddress();
      await registerVerified(app, verified);
      const failingSmtp = await startSmtpFixture({ rejectMail: true });
      const logger = createLogger({
        service: "auth-refusal-test",
        level: "silent",
      });
      const sender = createSmtpAuthEmailSender({
        smtpUrl: failingSmtp.url,
        from: "accounts@lantern-auth.test",
        publicUrl: origin,
        nodeEnv: "test",
        logger,
      });
      try {
        const failingAuth = createAuth(database.db, {
          secret: "integration-test-secret-with-at-least-32-characters",
          baseUrl: origin,
          trustedOrigins: [origin],
          signupEnabled: true,
          email: sender,
          logger,
        });
        const failingApp = createApp({
          database,
          auth: failingAuth,
          trustedOrigins: [origin],
          logger,
        });
        const results = [];
        for (const address of [unverified, verified, emailAddress()]) {
          const result = await request(failingApp)
            .post("/api/auth/send-verification-email")
            .set("origin", origin)
            .set("x-forwarded-for", clientIp())
            .send({ email: address, callbackURL: `${origin}/account` });
          expect(result.status).toBe(200);
          results.push(result.body as unknown);
        }
        expect(results[0]).toEqual(results[1]);
        expect(results[1]).toEqual(results[2]);
        await vi.waitFor(() => expect(failingSmtp.refusedCount()).toBe(1));
        expect(failingSmtp.messages).toHaveLength(0);
        const records = await database.sql<
          Array<{ email_verified: boolean }>
        >`SELECT email_verified FROM "user" WHERE email = ${unverified}`;
        expect(records).toEqual([{ email_verified: false }]);
      } finally {
        await sender.close();
        await failingSmtp.close();
      }
    });

    it("keeps recovery responses generic and reset tokens one-use, expires tokens, and revokes prior sessions", async () => {
      const address = emailAddress();
      await registerVerified(app, address);
      const firstSession = await signIn(app, address, oldPassword);
      const secondSession = await signIn(app, address, oldPassword);

      const existing = await request(app)
        .post("/api/auth/request-password-reset")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({ email: address });
      const unknown = await request(app)
        .post("/api/auth/request-password-reset")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({ email: emailAddress() });
      expect(existing.status).toBe(200);
      expect(unknown.status).toBe(200);
      expect(existing.body).toEqual(unknown.body);

      const expiredMail = await waitForMail("password_reset", address);
      const expiredToken = resetToken(extractAuthUrl(expiredMail));
      const expiredRows = await database.sql`
        UPDATE verification SET expires_at = now() - interval '1 minute'
        WHERE identifier = ${`reset-password:${expiredToken}`}
        RETURNING id
      `;
      expect(expiredRows).toHaveLength(1);
      const expired = await request(app)
        .post("/api/auth/reset-password")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({ token: expiredToken, newPassword });
      expect(expired.status).toBe(400);

      const invalid = await request(app)
        .post("/api/auth/reset-password")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({ token: "invalid-token-from-test", newPassword });
      expect(invalid.status).toBe(400);
      expect((await signIn(app, address, oldPassword)).length).toBeGreaterThan(
        0,
      );

      const freshRequest = await request(app)
        .post("/api/auth/request-password-reset")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({ email: address });
      expect(freshRequest.status).toBe(200);
      const freshMail = await waitForMail(
        "password_reset",
        address,
        expiredMail,
      );
      const token = resetToken(extractAuthUrl(freshMail));
      const reset = await request(app)
        .post("/api/auth/reset-password")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({ token, newPassword });
      expect(reset.status).toBe(200);

      const reused = await request(app)
        .post("/api/auth/reset-password")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({ token, newPassword: `${newPassword}-again` });
      expect(reused.status).toBe(400);
      expect(
        (
          await request(app)
            .get("/api/account/workspace")
            .set("cookie", firstSession)
        ).status,
      ).toBe(401);
      expect(
        (
          await request(app)
            .get("/api/account/workspace")
            .set("cookie", secondSession)
        ).status,
      ).toBe(401);
      const rejectedOldPassword = await request(app)
        .post("/api/auth/sign-in/email")
        .set("origin", origin)
        .set("x-forwarded-for", clientIp())
        .send({ email: address, password: oldPassword });
      expect(rejectedOldPassword.status).toBe(401);
      const newSession = await signIn(app, address, newPassword);
      expect(
        (
          await request(app)
            .get("/api/account/workspace")
            .set("cookie", newSession)
        ).status,
      ).toBe(200);
    });
  });

  async function registerVerified(
    targetApp: ReturnType<typeof createApp>,
    address: string,
  ) {
    const result = await signupAt(targetApp, address);
    expect(result.status).toBe(200);
    const mail = await waitForMail("verification", address);
    const url = extractAuthUrl(mail);
    expect(
      (
        await request(targetApp)
          .get(`${url.pathname}${url.search}`)
          .set("origin", origin)
      ).status,
    ).toBe(302);
  }

  async function signupAt(
    targetApp: ReturnType<typeof createApp>,
    address: string,
  ) {
    return request(targetApp)
      .post("/api/auth/sign-up/email")
      .set("origin", origin)
      .set("x-forwarded-for", clientIp())
      .send({ name: "SMTP account", email: address, password: oldPassword });
  }

  async function signIn(
    targetApp: ReturnType<typeof createApp>,
    address: string,
    password: string,
  ) {
    const response = await request(targetApp)
      .post("/api/auth/sign-in/email")
      .set("origin", origin)
      .set("x-forwarded-for", clientIp())
      .send({ email: address, password });
    expect(response.status).toBe(200);
    const cookie = cookieHeader(response.headers["set-cookie"]);
    if (!cookie)
      throw new Error("Better Auth sign-in returned no session cookie");
    return cookie;
  }

  async function waitForMail(
    purpose: "verification" | "password_reset",
    address: string,
    after?: SmtpFixtureMessage,
  ): Promise<SmtpFixtureMessage> {
    const subject =
      purpose === "verification"
        ? "Verify your Lantern account"
        : "Reset your Lantern password";
    const priorMessage = after ? smtp.messages.indexOf(after) : -1;
    return smtp.waitForMessage(
      (message) =>
        message.subject === subject &&
        message.to.includes(address) &&
        smtp.messages.indexOf(message) > priorMessage,
    );
  }
}

describe("public authentication configuration", () => {
  it("refuses public signup when no managed email sender is configured", async () => {
    const logger = createLogger({
      service: "auth-email-config-test",
      level: "silent",
    });
    const database = createDatabaseClient("postgres://localhost/lantern_test");
    expect(() =>
      createAuth(database.db, {
        secret: "integration-test-secret-with-at-least-32-characters",
        baseUrl: origin,
        trustedOrigins: [origin],
        signupEnabled: true,
        logger: logger as LanternLogger,
      }),
    ).toThrow("Public registration requires authentication email delivery");
    await database.close();
  });
});

describe("loopback SMTP fixture", () => {
  it("accepts a real Nodemailer SMTP message and parses its MIME body", async () => {
    const smtp = await startSmtpFixture();
    const sender = createSmtpAuthEmailSender({
      smtpUrl: smtp.url,
      from: "accounts@lantern-auth.test",
      publicUrl: origin,
      nodeEnv: "test",
      logger: createLogger({
        service: "auth-smtp-fixture-test",
        level: "silent",
      }),
    });
    try {
      await sender.send({
        purpose: "verification",
        userId: "smtp-fixture-user",
        to: "owner@example.test",
        url: `${origin}/api/auth/verify-email?token=fixture-token`,
      });
      const message = await smtp.waitForMessage((item) =>
        item.to.includes("owner@example.test"),
      );
      expect(message).toMatchObject({
        from: "accounts@lantern-auth.test",
        to: ["owner@example.test"],
        subject: "Verify your Lantern account",
      });
      expect(message.text).toContain(
        `${origin}/api/auth/verify-email?token=fixture-token`,
      );
    } finally {
      await sender.close();
      await smtp.close();
    }
  });
});

function emailAddress(): string {
  return `${randomUUID()}@example.test`;
}

function cookieHeader(value: string[] | string | undefined): string {
  const values = typeof value === "string" ? [value] : value;
  return values?.map((entry) => entry.split(";", 1)[0]).join("; ") ?? "";
}

function extractAuthUrl(message: SmtpFixtureMessage): URL {
  const value = /https?:\/\/[^\s<>]+/.exec(message.text)?.[0];
  if (!value)
    throw new Error("SMTP fixture message contained no authentication URL");
  return new URL(value);
}

function resetToken(url: URL): string {
  const match = /^\/api\/auth\/reset-password\/([^/]+)$/.exec(url.pathname);
  if (!match?.[1]) throw new Error("Unexpected Better Auth reset URL path");
  return decodeURIComponent(match[1]);
}
