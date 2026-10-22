import { EventEmitter, once } from "node:events";
import type { AddressInfo } from "node:net";
import { simpleParser } from "mailparser";
import smtpServer from "smtp-server";

const MAX_MESSAGES = 32;
const MAX_MESSAGE_BYTES = 32 * 1024;

export type SmtpFixtureMessage = {
  from: string;
  to: string[];
  subject: string;
  text: string;
};

/** A bounded, loopback-only SMTP sink for integration tests. */
export async function startSmtpFixture(
  options: {
    port?: number;
    rejectMail?: boolean;
    tls?: { key: string; cert: string };
  } = {},
): Promise<{
  url: string;
  messages: SmtpFixtureMessage[];
  refusedCount(): number;
  waitForMessage(
    predicate: (message: SmtpFixtureMessage) => boolean,
  ): Promise<SmtpFixtureMessage>;
  close(): Promise<void>;
}> {
  const messages: SmtpFixtureMessage[] = [];
  let refusedCount = 0;
  const messageEvents = new EventEmitter();
  const server = new smtpServer.SMTPServer({
    secure: options.tls !== undefined,
    ...(options.tls ?? {}),
    authOptional: true,
    disabledCommands: ["AUTH", "STARTTLS"],
    logger: false,
    size: MAX_MESSAGE_BYTES,
    rejectOversized: true,
    maxClients: 8,
    onData(stream, _session, callback) {
      void simpleParser(stream, {
        maxHtmlLengthToParse: 0,
        skipHtmlToText: true,
        skipTextToHtml: true,
      }).then(
        (parsed) => {
          if (options.rejectMail) {
            refusedCount += 1;
            callback(new Error("SMTP fixture refused delivery"));
            return;
          }
          if (
            stream.sizeExceeded ||
            parsed.attachments.length > 0 ||
            typeof parsed.text !== "string" ||
            messages.length >= MAX_MESSAGES
          ) {
            callback(new Error("SMTP fixture rejected message"));
            return;
          }
          const from = parsed.from?.value[0]?.address;
          const groups = parsed.to
            ? Array.isArray(parsed.to)
              ? parsed.to
              : [parsed.to]
            : [];
          const to = groups
            .flatMap((recipient) => recipient.value)
            .map((recipient) => recipient.address)
            .filter((address): address is string => Boolean(address));
          if (!from || !to.length || !parsed.subject) {
            callback(new Error("SMTP fixture rejected malformed message"));
            return;
          }
          const message = {
            from,
            to,
            subject: parsed.subject,
            text: parsed.text,
          };
          messages.push(message);
          messageEvents.emit("message", message);
          callback(null, "queued");
        },
        () => callback(new Error("SMTP fixture could not parse message")),
      );
    },
  });

  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server.server, "listening");
  const address = server.server.address() as AddressInfo;
  return {
    url: `${options.tls ? "smtps" : "smtp"}://127.0.0.1:${address.port.toString()}`,
    messages,
    refusedCount: () => refusedCount,
    async waitForMessage(predicate) {
      const existing = messages.find(predicate);
      if (existing) return existing;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          messageEvents.off("message", onMessage);
          reject(new Error("Timed out waiting for fixture email"));
        }, 10_000);
        timeout.unref();
        const onMessage = (message: SmtpFixtureMessage) => {
          if (!predicate(message)) return;
          clearTimeout(timeout);
          messageEvents.off("message", onMessage);
          resolve(message);
        };
        // The sink emits only test-owned parsed messages; no contents go to logs.
        messageEvents.on("message", onMessage);
        const arrived = messages.find(predicate);
        if (arrived) onMessage(arrived);
      });
    },
    async close() {
      if (!server.server.listening) return;
      server.close();
      await once(server.server, "close");
    },
  };
}
