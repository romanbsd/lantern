import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LanternLogger } from "@lantern/observability";

const mocks = vi.hoisted(() => ({ createTransport: vi.fn() }));
vi.mock("nodemailer", () => ({
  default: { createTransport: mocks.createTransport },
}));

import { createSmtpAuthEmailSender } from "../src/auth-email.js";

describe("managed authentication SMTP sender", () => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as LanternLogger;
  let sendMail: ReturnType<typeof vi.fn>;
  let closeTransport: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    sendMail = vi
      .fn()
      .mockResolvedValue({ accepted: ["customer@example.test"], rejected: [] });
    closeTransport = vi.fn();
    mocks.createTransport.mockReturnValue({ sendMail, close: closeTransport });
  });

  it("locks transport TLS and message access options, then sends only the fixed plain-text auth message", async () => {
    const sender = createSmtpAuthEmailSender({
      smtpUrl: "smtp://mailer:secret@127.0.0.1:2525",
      from: "accounts@example.test",
      publicUrl: "https://lantern.example.test",
      nodeEnv: "test",
      logger,
    });
    const [transportOptions] = mocks.createTransport.mock.calls[0] ?? [];

    expect(transportOptions).toMatchObject({
      host: "127.0.0.1",
      port: 2525,
      secure: false,
      tls: { rejectUnauthorized: true },
      debug: false,
      logger: false,
      transactionLog: false,
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: expect.any(Number),
      greetingTimeout: expect.any(Number),
      socketTimeout: expect.any(Number),
      maxConnections: 8,
    });
    expect(transportOptions).not.toHaveProperty("requireTLS", false);
    await sender.send({
      purpose: "verification",
      userId: "user-opaque-1",
      to: "customer@example.test",
      url: "https://lantern.example.test/api/auth/verify-email?token=secret-token",
    });
    expect(sendMail).toHaveBeenCalledWith({
      from: "accounts@example.test",
      to: "customer@example.test",
      subject: "Verify your Lantern account",
      text: expect.stringContaining(
        "https://lantern.example.test/api/auth/verify-email?token=secret-token",
      ),
    });
    expect(sendMail.mock.calls[0]?.[0]).not.toHaveProperty("html");
    expect(sendMail.mock.calls[0]?.[0]).not.toHaveProperty("attachments");
  });

  it("requires SMTPS or STARTTLS for remote SMTP", () => {
    createSmtpAuthEmailSender({
      smtpUrl: "smtp://mailer:secret@mail.example.test:587",
      from: "accounts@example.test",
      publicUrl: "https://lantern.example.test",
      nodeEnv: "production",
      logger,
    });
    expect(mocks.createTransport.mock.calls[0]?.[0]).toMatchObject({
      secure: false,
      requireTLS: true,
    });

    mocks.createTransport.mockClear();
    createSmtpAuthEmailSender({
      smtpUrl: "smtps://mailer:secret@mail.example.test:465",
      from: "accounts@example.test",
      publicUrl: "https://lantern.example.test",
      nodeEnv: "production",
      logger,
    });
    expect(mocks.createTransport.mock.calls[0]?.[0]).toMatchObject({
      secure: true,
    });
  });

  it.each([
    "smtp://mailer:secret@mail.example.test:587?secure=false",
    "smtp://mailer:secret@mail.example.test:587#fragment",
    "smtp://mailer:secret@mail.example.test:587/other",
    "http://mailer:secret@mail.example.test:80",
  ])("rejects unsafe SMTP endpoint URL %s", (smtpUrl) => {
    expect(() =>
      createSmtpAuthEmailSender({
        smtpUrl,
        from: "accounts@example.test",
        publicUrl: "https://lantern.example.test",
        nodeEnv: "test",
        logger,
      }),
    ).toThrow();
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });

  it.each([
    "bad mailbox",
    "a@b",
    "accounts@example.test\r\nBcc: victim@example.test",
  ])("rejects invalid configured sender mailbox %s", (from) => {
    expect(() =>
      createSmtpAuthEmailSender({
        smtpUrl: "smtps://mail.example.test:465",
        from,
        publicUrl: "https://lantern.example.test",
        nodeEnv: "production",
        logger,
      }),
    ).toThrow("Invalid from mailbox");
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });

  it("rejects invalid recipients and callbacks before dispatch", async () => {
    const sender = createSender();
    await expect(
      sender.send({
        purpose: "verification",
        userId: "user-1",
        to: "bad\r\nBcc: victim@example.test",
        url: "https://lantern.example.test/api/auth/verify-email?token=secret",
      }),
    ).rejects.toThrow("Invalid authentication email request");
    await expect(
      sender.send({
        purpose: "verification",
        userId: "user-1",
        to: "customer@example.test",
        url: "https://evil.example.test/api/auth/verify-email?token=secret",
      }),
    ).rejects.toThrow("Invalid authentication email request");
    await expect(
      sender.send({
        purpose: "verification",
        userId: "user-1",
        to: "customer@example.test",
        url: "https://lantern.example.test/account?next=/api/auth/verify-email",
      }),
    ).rejects.toThrow("Invalid authentication email request");
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("refuses excess pending work without dispatch and drains accepted sends on close", async () => {
    const releases: Array<
      (value: { accepted: string[]; rejected: string[] }) => void
    > = [];
    sendMail.mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-misused-promises
      () =>
        // The mocked transport deliberately holds each send until the test releases it.
        new Promise((resolve) => {
          releases.push(resolve);
        }),
    );
    const sender = createSender();
    const accepted = Array.from({ length: 8 }, (_, index) =>
      sender.send({
        purpose: "password_reset",
        userId: `user-${index.toString()}`,
        to: "customer@example.test",
        url: "https://lantern.example.test/api/auth/request-password-reset?token=secret",
      }),
    );
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalledTimes(8));
    await expect(
      sender.send({
        purpose: "verification",
        userId: "overload-user",
        to: "customer@example.test",
        url: "https://lantern.example.test/api/auth/verify-email?token=secret",
      }),
    ).rejects.toThrow("capacity exceeded");
    expect(sendMail).toHaveBeenCalledTimes(8);

    let closed = false;
    const closing = sender.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    for (const release of releases) {
      release({ accepted: ["customer@example.test"], rejected: [] });
    }
    await Promise.all(accepted);
    await closing;
    expect(closeTransport).toHaveBeenCalledTimes(1);
    await expect(
      sender.send({
        purpose: "verification",
        userId: "user-after-close",
        to: "customer@example.test",
        url: "https://lantern.example.test/api/auth/verify-email?token=secret",
      }),
    ).rejects.toThrow("closing");
    expect(sendMail).toHaveBeenCalledTimes(8);
  });

  it("converts provider and recipient rejection into safe failures and logs no sensitive data", async () => {
    sendMail.mockRejectedValueOnce(
      new Error("535 secret-password token=reset-secret smtp.reply"),
    );
    const sender = createSender();
    await expect(
      sender.send({
        purpose: "password_reset",
        userId: "opaque-user-2",
        to: "customer@example.test",
        url: "https://lantern.example.test/api/auth/reset-password?token=reset-secret",
      }),
    ).rejects.toThrow("smtp_send_failed");

    sendMail.mockResolvedValueOnce({
      accepted: [],
      rejected: ["customer@example.test"],
    });
    await expect(
      sender.send({
        purpose: "verification",
        userId: "opaque-user-2",
        to: "customer@example.test",
        url: "https://lantern.example.test/api/auth/verify-email?token=verify-secret",
      }),
    ).rejects.toThrow("recipient_rejected");
    const logged = JSON.stringify({
      errors: vi.mocked(logger.error).mock.calls,
      infos: vi.mocked(logger.info).mock.calls,
    });
    expect(logged).toContain("opaque-user-2");
    expect(logged).not.toContain("customer@example.test");
    expect(logged).not.toContain("secret-password");
    expect(logged).not.toContain("smtp.reply");
    expect(logged).not.toContain("reset-secret");
    expect(logged).not.toContain("verify-secret");
  });

  function createSender() {
    return createSmtpAuthEmailSender({
      smtpUrl: "smtps://mail.example.test:465",
      from: "accounts@example.test",
      publicUrl: "https://lantern.example.test",
      nodeEnv: "test",
      logger,
    });
  }
});
