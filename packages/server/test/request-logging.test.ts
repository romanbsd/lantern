import { Writable } from "node:stream";
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createLogger } from "@lantern/observability";
import { requestLogging } from "../src/request-logging.js";

function appWithCapturedLogs() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: unknown, _encoding, callback) {
      if (!Buffer.isBuffer(chunk) && typeof chunk !== "string") {
        throw new Error("Unexpected logger output type");
      }
      lines.push(Buffer.isBuffer(chunk) ? chunk.toString() : chunk);
      callback();
    },
  });
  const logger = createLogger({
    service: "lantern-server",
    environment: "test",
    level: "info",
    destination,
  });
  const app = express();
  app.set("trust proxy", 1);
  app.use(requestLogging(logger));
  app.get("/ok", (_request, response) => response.json({ ok: true }));
  app.get("/unavailable", (_request, response) =>
    response.status(503).json({ error: "unavailable" }),
  );
  app.get("/conversations/:externalConversationId", (_request, response) =>
    response.json({ ok: true }),
  );
  return { app, lines };
}

function appRejectingBeforeRouting() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: unknown, _encoding, callback) {
      if (!Buffer.isBuffer(chunk) && typeof chunk !== "string") {
        throw new Error("Unexpected logger output type");
      }
      lines.push(Buffer.isBuffer(chunk) ? chunk.toString() : chunk);
      callback();
    },
  });
  const logger = createLogger({
    service: "lantern-server",
    environment: "test",
    level: "info",
    destination,
  });
  const app = express();
  app.set("trust proxy", 1);
  app.use(requestLogging(logger));
  // Simulates requireTrustedOrigin/requireOperator rejecting a request
  // before it ever reaches a matched route, so request.route is undefined.
  app.use((_request, response) => {
    response.status(403).json({ error: "forbidden" });
  });
  app.get(
    "/api/applications/:applicationId/support-investigation/connections/:connectionId/endpoints/:endpointId/conversations/:externalConversationId",
    (_request, response) => response.json({ ok: true }),
  );
  return { app, lines };
}

describe("requestLogging", () => {
  it("propagates safe request IDs and records structured completion data", async () => {
    const { app, lines } = appWithCapturedLogs();
    const response = await request(app)
      .get("/ok?secret=not-logged")
      .set("x-request-id", "external-request-123")
      .set(
        "traceparent",
        "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01",
      );
    expect(response.header["x-request-id"]).toBe("external-request-123");
    const event = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(event).toMatchObject({
      level: "info",
      eventType: "http.request.completed",
      requestId: "external-request-123",
      traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      method: "GET",
      path: "/ok",
      statusCode: 200,
      aborted: false,
    });
    expect(JSON.stringify(event)).not.toContain("not-logged");
  });

  it("logs the matched route template, not the raw path parameter value", async () => {
    const { app, lines } = appWithCapturedLogs();
    await request(app).get("/conversations/raw-external-id-12345");
    const event = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(event.path).toBe("/conversations/:externalConversationId");
    expect(JSON.stringify(event)).not.toContain("raw-external-id-12345");
  });

  it("redacts a support-investigation conversation id even when rejected before routing", async () => {
    const { app, lines } = appRejectingBeforeRouting();
    await request(app).get(
      "/api/applications/app-1/support-investigation/connections/conn-1/endpoints/endpoint-1/conversations/12345",
    );
    const event = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(event.path).toBe(
      "/api/applications/app-1/support-investigation/connections/conn-1/endpoints/endpoint-1/conversations/:externalConversationId",
    );
    expect(JSON.stringify(event)).not.toContain("12345");
  });

  it("redacts a support-investigation conversation id with a trailing slash, rejected before routing", async () => {
    const { app, lines } = appRejectingBeforeRouting();
    await request(app).get(
      "/api/applications/app-1/support-investigation/connections/conn-1/endpoints/endpoint-1/conversations/12345/",
    );
    const event = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(event.path).toBe(
      "/api/applications/app-1/support-investigation/connections/conn-1/endpoints/endpoint-1/conversations/:externalConversationId",
    );
    expect(JSON.stringify(event)).not.toContain("12345");
  });

  it("redacts a support-investigation conversation id with a mixed-case path, rejected before routing", async () => {
    const { app, lines } = appRejectingBeforeRouting();
    await request(app).get(
      "/api/applications/app-1/Support-Investigation/connections/conn-1/endpoints/endpoint-1/conversations/12345",
    );
    const event = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(event.path).toBe(
      "/api/applications/app-1/Support-Investigation/connections/conn-1/endpoints/endpoint-1/conversations/:externalConversationId",
    );
    expect(JSON.stringify(event)).not.toContain("12345");
  });

  it("redacts a support-investigation message id even when rejected before routing", async () => {
    const { app, lines } = appRejectingBeforeRouting();
    await request(app).get(
      "/api/applications/app-1/support-investigation/connections/conn-1/endpoints/endpoint-1/conversations/12345/messages/67890",
    );
    const event = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(event.path).toBe(
      "/api/applications/app-1/support-investigation/connections/conn-1/endpoints/endpoint-1/conversations/:externalConversationId/messages/:externalMessageId",
    );
    expect(JSON.stringify(event)).not.toContain("12345");
    expect(JSON.stringify(event)).not.toContain("67890");
  });

  it("redacts a support-investigation message id even with an extra trailing path segment, rejected before routing", async () => {
    const { app, lines } = appRejectingBeforeRouting();
    await request(app).get(
      "/api/applications/app-1/support-investigation/connections/conn-1/endpoints/endpoint-1/conversations/12345/messages/67890/extra",
    );
    const event = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(event.path).toBe(
      "/api/applications/app-1/support-investigation/connections/conn-1/endpoints/endpoint-1/conversations/:externalConversationId/messages/:externalMessageId",
    );
    expect(JSON.stringify(event)).not.toContain("12345");
    expect(JSON.stringify(event)).not.toContain("67890");
    expect(JSON.stringify(event)).not.toContain("extra");
  });

  it("rejects unsafe correlation input and logs server failures as errors", async () => {
    const { app, lines } = appWithCapturedLogs();
    const response = await request(app)
      .get("/unavailable")
      .set("x-request-id", "bad id with spaces")
      .set("x-correlation-id", "also unsafe")
      .set("user-agent", "x".repeat(1_000));
    expect(response.header["x-request-id"]).toMatch(
      /^[a-f0-9]{8}-[a-f0-9-]{27}$/,
    );
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      level: "error",
      eventType: "http.request.completed",
      path: "/unavailable",
      statusCode: 503,
      correlationId: response.header["x-request-id"],
      userAgent: "x".repeat(512),
    });
  });
});
