import { describe, expect, it, vi } from "vitest";
import {
  addTelemetryCounter,
  recordOperationalAlert,
  recordTelemetryHistogram,
  resolveOperationalAlert,
  startTelemetrySpan,
  startTelemetry,
  withTelemetrySpan,
} from "../src/index.js";

describe("telemetry", () => {
  it("can be disabled without opening a metrics listener", async () => {
    const runtime = startTelemetry({ service: "test", disabled: true });
    expect(runtime.metricsUrl).toBeNull();
    await expect(runtime.shutdown()).resolves.toBeUndefined();
  });

  it("does not change operation errors while recording a span", async () => {
    const failure = new Error("provider unavailable");
    await expect(
      withTelemetrySpan("test.operation", {}, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });

  it("records successful spans and lazily reuses metric instruments", async () => {
    await expect(
      withTelemetrySpan("test.success", {}, async () => "ok"),
    ).resolves.toBe("ok");
    addTelemetryCounter("test_counter", 1, { outcome: "ok" });
    addTelemetryCounter("test_counter", 2, { outcome: "ok" });
    recordTelemetryHistogram("test_duration", 12, { outcome: "ok" });
    recordTelemetryHistogram("test_duration", 18, { outcome: "ok" });

    const span = startTelemetrySpan(
      "test.child",
      {},
      {
        traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        spanId: "bbbbbbbbbbbbbbbb",
        traceFlags: 1,
      },
    );
    span.end(new Error("controlled failure"));
    span.end();
  });

  it("logs alert persistence failures without masking the original failure path", async () => {
    const logger = { error: vi.fn() };
    await expect(
      recordOperationalAlert(
        { raise: async () => Promise.reject(new Error("database offline")) },
        logger,
        {
          fingerprint: "run:1",
          kind: "agent_run.permanent_failure",
          severity: "error",
          message: "Provider failed",
        },
      ),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "operational_alert.write_failed" }),
      "Failed to persist operational alert",
    );
  });

  it("supports absent and successful alert recorders", async () => {
    const input = {
      fingerprint: "run:1",
      kind: "agent_run.permanent_failure",
      severity: "error" as const,
      message: "Provider failed",
    };
    await expect(
      recordOperationalAlert(undefined, undefined, input),
    ).resolves.toBeUndefined();
    const raise = vi.fn(async () => undefined);
    await recordOperationalAlert({ raise }, undefined, input);
    expect(raise).toHaveBeenCalledWith(input);
  });

  it("resolves recovered alerts and reports resolution failures", async () => {
    const logger = { error: vi.fn() };
    await expect(
      resolveOperationalAlert(undefined, logger, "projection:1"),
    ).resolves.toBeUndefined();
    await expect(
      resolveOperationalAlert(
        { raise: vi.fn(), resolve: async () => true },
        logger,
        "projection:1",
      ),
    ).resolves.toBeUndefined();
    await resolveOperationalAlert(
      {
        raise: vi.fn(),
        // Exercise defensive handling for a non-Error persistence rejection.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        resolve: async () => Promise.reject("database offline"),
      },
      logger,
      "projection:1",
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "operational_alert.resolve_failed",
      }),
      "Failed to resolve operational alert",
    );
  });
});
