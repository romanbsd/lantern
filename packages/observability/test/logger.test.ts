import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  createLogger,
  normalizeError,
  parseLogLevel,
  sanitizeForLogging,
  withLogContext,
} from "../src/index.js";

function captureLogger() {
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
  return {
    lines,
    logger: createLogger({
      service: "test-service",
      environment: "test",
      level: "trace",
      destination,
    }),
  };
}

describe("production logger", () => {
  it("emits structured context across asynchronous work", async () => {
    const capture = captureLogger();
    await withLogContext(
      {
        requestId: "request-123",
        traceId: "trace-123",
        applicationId: "application-123",
      },
      async () => {
        await Promise.resolve();
        capture.logger.info(
          { eventType: "test.completed" },
          "Operation completed",
        );
      },
    );

    expect(JSON.parse(capture.lines[0] ?? "{}")).toMatchObject({
      level: "info",
      service: "test-service",
      environment: "test",
      requestId: "request-123",
      traceId: "trace-123",
      applicationId: "application-123",
      eventType: "test.completed",
      msg: "Operation completed",
    });
  });

  it("redacts credentials and serializes errors with stacks", () => {
    const capture = captureLogger();
    capture.logger.error(
      {
        err: new Error("provider unavailable"),
        authorization: "Bearer secret",
        headers: { cookie: "session=secret" },
        environment: { OPENAI_API_KEY: "sk-secret" },
        metadata: { nested: { password: "deep-secret" } },
        originalError: new TypeError("cleanup failed"),
      },
      "Request failed",
    );
    const event = JSON.parse(capture.lines[0] ?? "{}") as Record<
      string,
      unknown
    >;
    expect(event).toMatchObject({
      authorization: "[REDACTED]",
      headers: { cookie: "[REDACTED]" },
      environment: { OPENAI_API_KEY: "[REDACTED]" },
      metadata: { nested: { password: "[REDACTED]" } },
      err: { type: "Error", message: "provider unavailable" },
      originalError: { type: "TypeError", message: "cleanup failed" },
    });
    expect((event.err as { stack: string }).stack).toContain(
      "provider unavailable",
    );
  });
});

describe("log value safety", () => {
  it("redacts nested sensitive values, cycles, and excessive payloads", () => {
    const value: Record<string, unknown> = {
      password: "hidden",
      nested: { apiKey: "hidden", text: "x".repeat(5_000) },
    };
    value.self = value;
    expect(sanitizeForLogging(value)).toEqual({
      password: "[REDACTED]",
      nested: {
        apiKey: "[REDACTED]",
        text: `${"x".repeat(4_096)}[TRUNCATED]`,
      },
      self: "[CIRCULAR]",
    });
  });

  it("normalizes values thrown by third-party code", () => {
    expect(normalizeError("failed")).toMatchObject({ message: "failed" });
    expect(normalizeError({ code: "bad" })).toMatchObject({
      message: "Non-Error value thrown",
      cause: { code: "bad" },
    });
  });

  it("serializes error objects into JSON-safe diagnostics", () => {
    expect(sanitizeForLogging(new Error("provider unavailable"))).toMatchObject(
      {
        type: "Error",
        message: "provider unavailable",
      },
    );
    expect(
      sanitizeForLogging(
        new Error("outer", { cause: new TypeError("inner cause") }),
      ),
    ).toMatchObject({
      type: "Error",
      message: "outer",
      cause: { type: "TypeError", message: "inner cause" },
    });
  });

  it("parses and validates the shared log level", () => {
    expect(parseLogLevel(undefined)).toBe("info");
    expect(parseLogLevel("  debug ")).toBe("debug");
    expect(() => parseLogLevel("verbose")).toThrow(/LANTERN_LOG_LEVEL/);
  });
});
