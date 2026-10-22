#!/usr/bin/env node
// Disposable test-only loopback inbox. Never install in production.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { startSmtpFixture } from "../test-support/smtp-fixture.ts";

const sink = await startSmtpFixture({
  port: 2525,
  tls: {
    key: await readFile("/etc/lantern/e2e-key.pem", "utf8"),
    cert: await readFile("/etc/lantern/e2e-cert.pem", "utf8"),
  },
});
const inbox = createServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/messages") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(sink.messages));
});
inbox.listen(8025, "127.0.0.1");
process.once("SIGTERM", () => {
  inbox.close();
  void sink.close();
});
