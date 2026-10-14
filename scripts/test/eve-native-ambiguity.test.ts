import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  assertNativeAmbiguity,
  createNativeResponseLossBoundary,
  finishNativeAmbiguity,
  listenNativeBoundary,
  requireNativeRow,
} from "../eve-native-ambiguity.mjs";

function proof() {
  return {
    run: {
      id: "run",
      applicationId: "app",
      status: "dead_letter",
      output: null,
    },
    binding: {
      runId: "run",
      applicationId: "app",
      sessionId: null,
      status: "creating",
    },
    job: {
      id: "run",
      data: { runId: "run" },
      state: "completed",
      retry_count: 1,
    },
    commands: 1,
    attempts: 2,
    failures: [
      { payload: { retryable: true } },
      {
        payload: {
          retryable: false,
          message: "Run run has an unresolved Eve session creation",
        },
      },
    ],
    reservations: [
      {
        status: "reserved",
        actual_cost_micros: null,
        estimated_cost_micros: "10000",
      },
    ],
    audits: [{ event_type: "run.retry_queued" }, { event_type: "run.failed" }],
    effects: [
      { applicationId: "app", sessionId: "control" },
      { applicationId: "app", sessionId: "backend" },
    ],
    originalSessionId: "control",
    counters: {
      requests: 1,
      accepted: 1,
      drained: 1,
      rejected: 0,
      failures: 0,
    },
  };
}

it("requires backend execution, unchanged admission and unresolved accounting, not absence-as-zero", () => {
  expect(assertNativeAmbiguity(proof())).toBe("backend");
  for (const mutation of [
    { attempts: 1 },
    { commands: 2 },
    { audits: [] },
    { failures: [] },
    { effects: [] },
    { job: { ...proof().job, retry_count: 2 } },
    { binding: { ...proof().binding, sessionId: "backend" } },
    { binding: { ...proof().binding, applicationId: "foreign" } },
    { reservations: [{ ...proof().reservations[0], status: "released" }] },
    { reservations: [{ ...proof().reservations[0], actual_cost_micros: "0" }] },
    {
      reservations: [
        { ...proof().reservations[0], estimated_cost_micros: "0" },
      ],
    },
    { effects: [{ applicationId: "foreign", sessionId: "backend" }] },
    { counters: { ...proof().counters, requests: 2 } },
    { counters: { ...proof().counters, failures: 1 } },
    { counters: { ...proof().counters, drained: 0 } },
  ])
    expect(() => {
      assertNativeAmbiguity({ ...proof(), ...mutation });
    }).toThrow();
});

it("rejects missing/nonunique database evidence explicitly", () => {
  for (const rows of [[], [null], [1], [{}, {}], undefined])
    expect(() => {
      requireNativeRow(rows, "original job");
    }).toThrow("Native evidence missing or nonunique: original job");
  const row = { id: "owned" };
  expect(requireNativeRow([row], "original job")).toBe(row);
});

it("records listener faults after readiness and rejects startup faults without orphan listeners", async () => {
  const counters = { failures: 0 };
  const server = Object.assign(new EventEmitter(), {
    listen(_port: number, _host: string, ready: () => void) {
      ready();
    },
  });
  await listenNativeBoundary(server, counters);
  expect(server.listenerCount("error")).toBe(1);
  server.emit("error", new Error("late failure"));
  expect(counters.failures).toBe(1);
  const failed = Object.assign(new EventEmitter(), {
    listen() {
      failed.emit("error", new Error("listen failed"));
    },
  });
  await expect(listenNativeBoundary(failed, counters)).rejects.toThrow(
    "listen failed",
  );
  expect(counters.failures).toBe(2);
  expect(failed.listenerCount("error")).toBe(1);
});

it("attempts both cleanups and retains primary plus cleanup failures", async () => {
  const primary = new Error("proof failed"),
    stop = new Error("stop failed"),
    close = new Error("close failed");
  let closed = false;
  const result: unknown = await finishNativeAmbiguity(
    {
      stop() {
        throw stop;
      },
    },
    {
      close() {
        closed = true;
        throw close;
      },
    },
    primary,
  ).catch((error: unknown) => error);
  expect(closed).toBe(true);
  expect(result).toBeInstanceOf(AggregateError);
  expect(result).toMatchObject({
    cause: primary,
    errors: [primary, stop, close],
  });
});

describe("real loopback response-loss boundary", () => {
  it("refuses non-owned targets before opening a listener", async () => {
    for (const host of [
      "https://127.0.0.1:1234",
      "http://localhost:1234",
      "http://127.0.0.1:1234/path",
      "http://user:secret@127.0.0.1:1234",
      "http://127.0.0.1:1234?x=1",
    ])
      await expect(createNativeResponseLossBoundary(host)).rejects.toThrow(
        "Owned loopback",
      );
  });

  it.each([200, 201, 202, 503])(
    "drains an actual backend %s without forwarding identity or replaying",
    async (status) => {
      let effects = 0,
        body = "",
        authorization: string | undefined;
      const backend = createServer((incoming, outgoing) => {
        authorization = incoming.headers.authorization;
        incoming.setEncoding("utf8");
        incoming.on("data", (chunk: string) => {
          body += chunk;
        });
        incoming.on("end", () => {
          effects++;
          outgoing
            .writeHead(status, { "x-session-id": "backend-private" })
            .end("private-body");
        });
      });
      await new Promise<void>((resolve, reject) => {
        backend.once("error", reject);
        backend.listen(0, "127.0.0.1", resolve);
      });
      const address = backend.address();
      if (!address || typeof address === "string")
        throw new Error("Missing loopback address");
      const boundary = await createNativeResponseLossBoundary(
        `http://127.0.0.1:${String(address.port)}`,
      );
      try {
        await expect(
          fetch(`${boundary.baseUrl}/eve/v1/session`, {
            method: "POST",
            headers: { authorization: "Basic private" },
            body: "intended-body",
          }),
        ).rejects.toThrow();
        expect(effects).toBe(1);
        expect(body).toBe("intended-body");
        expect(authorization).toBe("Basic private");
        expect(boundary.counters.accepted).toBe(status < 300 ? 1 : 0);
        expect(boundary.counters.failures).toBe(status < 300 ? 0 : 1);
        expect(
          (
            await fetch(`${boundary.baseUrl}/eve/v1/session`, {
              method: "POST",
            })
          ).status,
        ).toBe(409);
        expect(
          (await fetch(`${boundary.baseUrl}/other`, { method: "POST" })).status,
        ).toBe(409);
        expect(effects).toBe(1);
        expect(boundary.counters.rejected).toBe(2);
        expect(JSON.stringify(boundary.counters)).not.toContain("private");
      } finally {
        await boundary.close();
        backend.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          backend.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
  );
});
