import nodemailer from "nodemailer";
import type { SendMailOptions, SMTPSentMessageInfo } from "nodemailer";
import { type LanternLogger } from "@lantern/observability";

type AuthEmailPurpose = "verification" | "password_reset";

export interface AuthEmailSender {
  send(input: {
    purpose: AuthEmailPurpose;
    userId: string;
    to: string;
    url: string;
  }): Promise<void>;
}

export interface ManagedAuthEmailSender extends AuthEmailSender {
  close(): Promise<void>;
}

type SmtpAuthEmailSenderOptions = {
  smtpUrl: string;
  from: string;
  publicUrl: string;
  nodeEnv: "development" | "test" | "production";
  logger: LanternLogger;
};

const MAX_PENDING_SENDS = 8;
const DRAIN_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 15_000;
const USER_ID_MAX_LENGTH = 128;

const subjects: Record<AuthEmailPurpose, string> = {
  verification: "Verify your Lantern account",
  password_reset: "Reset your Lantern password",
};

const messageBodies: Record<AuthEmailPurpose, (url: string) => string> = {
  verification: (url) =>
    `Verify your Lantern account by opening this link:\n\n${url}\n`,
  password_reset: (url) =>
    `Reset your Lantern password by opening this link:\n\n${url}\n`,
};

export function createSmtpAuthEmailSender(
  options: SmtpAuthEmailSenderOptions,
): ManagedAuthEmailSender {
  const smtp = parseSmtpUrl(options.smtpUrl, options.nodeEnv);
  const from = validateMailbox(options.from, "from");
  const publicUrl = parsePublicUrl(options.publicUrl);
  const transport = nodemailer.createTransport({
    ...smtp,
    tls: { rejectUnauthorized: true },
    debug: false,
    logger: false,
    transactionLog: false,
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: NETWORK_TIMEOUT_MS,
    greetingTimeout: NETWORK_TIMEOUT_MS,
    socketTimeout: NETWORK_TIMEOUT_MS,
    pool: true,
    maxConnections: MAX_PENDING_SENDS,
    maxMessages: 100,
  });

  const pending = new Set<Promise<void>>();
  let closing = false;
  let closePromise: Promise<void> | undefined;

  return {
    async send(input) {
      const purpose = isPurpose(input.purpose) ? input.purpose : undefined;
      let userId = "unknown";
      let to: string;
      let url: string;
      try {
        userId = validateUserId(input.userId);
        to = validateMailbox(input.to, "recipient");
        url = validateAuthUrl(input.url, publicUrl);
        if (!purpose)
          throw new Error("Unsupported authentication email purpose");
      } catch {
        options.logger.warn(
          {
            eventType: "auth.email_refused",
            actor: "better-auth",
            userId,
            purpose: purpose ?? "unknown",
            reason: "invalid_input",
          },
          "Authentication email refused",
        );
        throw new Error("Invalid authentication email request");
      }
      if (closing) {
        options.logger.warn(
          {
            eventType: "auth.email_refused",
            actor: "better-auth",
            userId,
            purpose,
            reason: "sender_closing",
          },
          "Authentication email refused",
        );
        throw new Error("Authentication email sender is closing");
      }
      if (pending.size >= MAX_PENDING_SENDS) {
        options.logger.warn(
          {
            eventType: "auth.email_refused",
            actor: "better-auth",
            userId,
            purpose,
            reason: "capacity_exceeded",
          },
          "Authentication email refused",
        );
        throw new Error("Authentication email capacity exceeded");
      }

      const operation = sendOne({
        transport,
        from,
        to,
        url,
        purpose,
        userId,
        logger: options.logger,
      });
      pending.add(operation);
      void operation.then(
        () => pending.delete(operation),
        () => pending.delete(operation),
      );
      return operation;
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (async () => {
        const drain = Promise.allSettled([...pending]).then(() => undefined);
        let timeout: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          drain,
          new Promise<void>((resolve) => {
            timeout = setTimeout(resolve, DRAIN_TIMEOUT_MS);
            timeout.unref();
          }),
        ]);
        if (timeout) clearTimeout(timeout);
        transport.close();
      })();
      return closePromise;
    },
  };
}

async function sendOne(input: {
  transport: {
    sendMail(options: SendMailOptions): Promise<SMTPSentMessageInfo>;
    close(): void;
  };
  from: string;
  to: string;
  url: string;
  purpose: AuthEmailPurpose;
  userId: string;
  logger: LanternLogger;
}): Promise<void> {
  const { transport, from, to, url, purpose, userId, logger } = input;
  try {
    const result = await transport.sendMail({
      from,
      to,
      subject: subjects[purpose],
      text: messageBodies[purpose](url),
    });
    const accepted = Array.isArray(result.accepted)
      ? result.accepted.some(
          (recipient) => recipient.toLowerCase() === to.toLowerCase(),
        )
      : false;
    const rejected = Array.isArray(result.rejected)
      ? result.rejected.some(
          (recipient) => recipient.toLowerCase() === to.toLowerCase(),
        )
      : false;
    if (!accepted || rejected) throw new SafeSmtpError("recipient_rejected");
    logger.info(
      { eventType: "auth.email_sent", actor: "better-auth", userId, purpose },
      "Authentication email accepted by SMTP server",
    );
  } catch (error) {
    const safe =
      error instanceof SafeSmtpError
        ? error
        : new SafeSmtpError("smtp_send_failed");
    logger.error(
      {
        eventType: "auth.email_failed",
        actor: "better-auth",
        userId,
        purpose,
        errorCode: safe.reason,
        err: safe,
      },
      "Authentication email delivery failed",
    );
    throw safe;
  }
}

class SafeSmtpError extends Error {
  constructor(readonly reason: "recipient_rejected" | "smtp_send_failed") {
    super(`Authentication email failed (${reason})`);
    this.name = "SafeSmtpError";
  }
}

function parseSmtpUrl(
  smtpUrl: string,
  nodeEnv: SmtpAuthEmailSenderOptions["nodeEnv"],
) {
  let url: URL;
  try {
    url = new URL(smtpUrl);
  } catch {
    throw new Error("Invalid SMTP URL");
  }
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:")
    throw new Error("SMTP URL must use smtp or smtps");
  if (url.search || url.hash)
    throw new Error("SMTP URL must not include query or fragment options");
  if (url.pathname !== "" && url.pathname !== "/")
    throw new Error("SMTP URL must not include a path");
  if (!url.hostname || url.hostname.includes("%") || !validPort(url.port))
    throw new Error("Invalid SMTP endpoint");

  const local = isLoopbackHost(url.hostname);
  const secure = url.protocol === "smtps:";
  if (
    !secure &&
    !(local && (nodeEnv === "development" || nodeEnv === "test"))
  ) {
    // Nodemailer enforces STARTTLS before authentication and message transfer.
    return {
      host: url.hostname,
      port: Number(url.port || 587),
      secure: false,
      requireTLS: true,
      auth: smtpAuth(url),
    };
  }
  if (!secure && !local)
    throw new Error(
      "Plain SMTP is only allowed for a local development mail sink",
    );
  return {
    host: url.hostname,
    port: Number(url.port || (secure ? 465 : 25)),
    secure,
    ...(smtpAuth(url) ? { auth: smtpAuth(url) } : {}),
  };
}

function smtpAuth(url: URL): { user: string; pass: string } | undefined {
  if (!url.username && !url.password) return undefined;
  if (!url.username || !url.password)
    throw new Error("SMTP credentials must include both username and password");
  try {
    return {
      user: decodeURIComponent(url.username),
      pass: decodeURIComponent(url.password),
    };
  } catch {
    throw new Error("Invalid SMTP credentials encoding");
  }
}

function validPort(port: string): boolean {
  return (
    port === "" ||
    (/^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65_535)
  );
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1"
  );
}

function validateMailbox(value: string, label: string): string {
  if (
    value.length > 254 ||
    /\s/.test(value) ||
    hasForbiddenMailboxCharacters(value) ||
    (value.match(/@/g) ?? []).length !== 1
  ) {
    throw new Error(`Invalid ${label} mailbox`);
  }
  const [local, domain] = value.split("@");
  if (
    !local ||
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
    !domain ||
    domain.length > 253 ||
    !domain.includes(".") ||
    domain
      .split(".")
      .some(
        (labelPart) =>
          !/^(?=.{1,63}$)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(
            labelPart,
          ),
      )
  ) {
    throw new Error(`Invalid ${label} mailbox`);
  }
  return value;
}

function parsePublicUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid public URL");
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid public URL");
  }
  return url;
}

function validateAuthUrl(value: string, publicUrl: URL): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid authentication callback URL");
  }
  if (
    hasControlCharacters(value) ||
    url.origin !== publicUrl.origin ||
    url.username ||
    url.password ||
    !(url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/"))
  ) {
    throw new Error(
      "Authentication callback URL is outside the trusted auth route",
    );
  }
  return url.toString();
}

function validateUserId(value: string): string {
  if (
    !value.trim() ||
    value.length > USER_ID_MAX_LENGTH ||
    hasControlCharacters(value)
  ) {
    throw new Error("Invalid authentication user identifier");
  }
  return value;
}

function isPurpose(value: string): value is AuthEmailPurpose {
  return value === "verification" || value === "password_reset";
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code < 32 || code === 127)) return true;
  }
  return false;
}

function hasForbiddenMailboxCharacters(value: string): boolean {
  for (const character of value) {
    if ('<>() ,;:"[]\\'.includes(character)) return true;
  }
  return false;
}
