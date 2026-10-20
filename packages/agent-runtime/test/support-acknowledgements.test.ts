import { describe, expect, it, vi } from "vitest";
import { createLogger } from "@lantern/observability";
import { SupportAcknowledgementScheduler } from "../src/support-acknowledgements.js";

describe("support acknowledgement scheduler", () => {
  it("does not overlap polling and shutdown awaits the initial in-flight tick", async () => {
    vi.useFakeTimers();
    let finishQuery!: (rows: never[]) => void;
    const pendingQuery = new Promise<never[]>((resolve) => {
      finishQuery = resolve;
    });
    const sql = vi.fn(() => pendingQuery);
    const scheduler = new SupportAcknowledgementScheduler(
      { sql } as never,
      {},
      { timeoutMs: 1_000, allowedHosts: [] },
      vi.fn(async () => undefined) as never,
      createLogger({ service: "test" }),
    );
    let started = false;
    const starting = scheduler.start().then(() => {
      started = true;
    });
    await vi.waitFor(() => expect(sql).toHaveBeenCalledTimes(1));
    await scheduler.start();
    expect(vi.getTimerCount()).toBe(1);

    let stopped = false;
    const stopping = scheduler.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sql).toHaveBeenCalledTimes(1);
    expect(stopped).toBe(false);

    finishQuery([]);
    await starting;
    await stopping;
    expect(started).toBe(true);
    expect(stopped).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sql).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
