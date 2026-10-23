import { describe, expect, it, vi } from "vitest";
import { readOperationsHealth } from "../src/operations-health.js";

describe("local operations health", () => {
  it("reads fixed local targets without caches/redirects and retains valid queue depth", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url) =>
        Response.json(
          String(url).includes(":3212")
            ? { status: "ok", queueDepth: 4 }
            : { status: "ok" },
        ),
      );
    const warn = vi.fn();
    expect(
      await readOperationsHealth({ fetchImpl, warn, host: "runwisp" }),
    ).toEqual([
      { key: "server", status: "ready", reason: "ok", queueDepth: null },
      { key: "worker", status: "ready", reason: "ok", queueDepth: 4 },
    ]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "http://runwisp:3210/healthz",
      "http://runwisp:3212/healthz",
    ]);
    for (const [, options] of fetchImpl.mock.calls)
      expect(options).toMatchObject({
        cache: "no-store",
        redirect: "error",
        signal: expect.any(AbortSignal),
      });
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not probe arbitrary hosts", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(
      readOperationsHealth({
        host: "169.254.169.254",
        fetchImpl,
        warn: vi.fn(),
      }),
    ).rejects.toThrow("Unsupported operations health host");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    null,
    {},
    { status: "not_ready" },
    { status: "ok", queueDepth: -1 },
    { status: "ok", queueDepth: 0.5 },
    { status: "ok", queueDepth: "0" },
    { status: "ok" },
  ])("never calls malformed worker response healthy: %j", async (body) => {
    const result = await readOperationsHealth({
      fetchImpl: vi
        .fn<typeof fetch>()
        .mockImplementation(async () => Response.json(body)),
      warn: vi.fn(),
    });
    expect(result[1]).toMatchObject({
      status: "unavailable",
      reason: "invalid_response",
      queueDepth: null,
    });
  });

  it("isolates one failure, logs safe codes and drops untrusted provider/error content", async () => {
    const secret = "private-upstream-secret";
    const warn = vi.fn();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error(secret))
      .mockResolvedValueOnce(
        Response.json({ status: "ok", queueDepth: 0, private: secret }),
      );
    const result = await readOperationsHealth({ fetchImpl, warn });
    expect(result[0]).toMatchObject({
      status: "unavailable",
      reason: "unreachable",
    });
    expect(result[1]).toMatchObject({ status: "ready", queueDepth: 0 });
    expect(warn).toHaveBeenCalledWith({
      eventType: "operations.probe_failed",
      component: "server",
      errorCode: "unreachable",
    });
    expect(JSON.stringify({ result, logs: warn.mock.calls })).not.toContain(
      secret,
    );
  });

  it("does not treat HTTP errors or malformed JSON as ready", async () => {
    const warn = vi.fn();
    const result = await readOperationsHealth({
      fetchImpl: vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response("private", { status: 503 }))
        .mockResolvedValueOnce(new Response("not-json")),
      warn,
    });
    expect(result.map((probe) => probe.reason)).toEqual([
      "http_failure",
      "unreachable",
    ]);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
