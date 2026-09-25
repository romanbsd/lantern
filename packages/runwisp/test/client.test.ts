import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RunWispUnixClient } from "../src/client.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("RunWispUnixClient", () => {
  it("lists tasks over a Unix socket without password auth", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-runwisp-sock-"));
    temporaryDirectories.push(directory);
    const socketPath = join(directory, "runwisp.sock");
    const server = createServer((request, response) => {
      expect(request.url).toBe("/api/tasks");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          items: [
            {
              name: "eve-director",
              kind: "service",
              state: "running",
              instances: 1,
              lastRun: { exitCode: null },
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve, reject) => {
      server.listen(socketPath, () => resolve());
      server.on("error", reject);
    });
    try {
      const client = new RunWispUnixClient({ socketPath });
      const tasks = await client.listTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.instances).toBe(1);
      expect(client.processStateFor(tasks[0]!)).toBe("running");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("surfaces supervisor-unreachable errors", async () => {
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-missing-runwisp.sock",
    });
    await expect(client.listTasks()).rejects.toThrow(/unreachable/i);
  });

  it("maps process states and exit codes from task snapshots", () => {
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
    });
    expect(client.processStateFor(null)).toBe("absent");
    expect(client.processStateFor({ name: "a", state: "fatal" })).toBe("fatal");
    expect(client.processStateFor({ name: "a", state: "restarting" })).toBe(
      "restarting",
    );
    expect(client.processStateFor({ name: "a", status: "stopped" })).toBe(
      "stopped",
    );
    expect(client.processStateFor({ name: "a", state: "active" })).toBe(
      "running",
    );
    expect(
      client.processStateFor({ name: "a", lastRun: { status: "running" } }),
    ).toBe("running");
    expect(client.processStateFor({ name: "a", state: "weird" })).toBe(
      "unknown",
    );
    expect(client.lastExitCode(null)).toBeNull();
    expect(
      client.lastExitCode({
        name: "a",
        lastRun: { exitCode: 7 },
      }),
    ).toBe(7);
    expect(
      client.lastExitCode({
        name: "a",
        instances: [{ lastExitCode: 3 }],
      }),
    ).toBe(3);
  });

  it("latestRun requests the newest run explicitly", async () => {
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
      fetchImpl: (async (input: RequestInfo) => {
        const url = String(input);
        if (url.includes("/api/tasks/")) {
          return new Response("missing", { status: 404 });
        }
        expect(url).toMatch(
          /^http:\/\/runwisp\.local\/api\/runs\?taskName=eve-director&limit=1&sortField=createdAt&sortDirection=desc$/,
        );
        return new Response(JSON.stringify({ items: [{ id: "run-b" }] }), {
          status: 200,
        });
      }) as never,
    });
    expect(await client.latestRun("eve-director")).toEqual(
      expect.objectContaining({ id: "run-b" }),
    );
    expect(await client.getTask("missing")).toBeNull();
  });

  it("lists runs through GET /api/runs and maps the documented run fields", async () => {
    const requests: string[] = [];
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
      fetchImpl: (async (input: RequestInfo) => {
        requests.push(String(input));
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "run-1",
                taskName: "eve-director",
                status: "failed",
                exitCode: 3,
                startedAt: "2026-09-25T10:00:00Z",
                endedAt: "2026-09-25T10:00:09Z",
              },
            ],
            total: 1,
          }),
          { status: 200 },
        );
      }) as never,
    });

    expect(await client.listRuns("eve-director")).toEqual([
      {
        id: "run-1",
        taskName: "eve-director",
        status: "failed",
        exitCode: 3,
        startedAt: "2026-09-25T10:00:00Z",
        endedAt: "2026-09-25T10:00:09Z",
      },
    ]);
    expect(requests[0]).toBe(
      "http://runwisp.local/api/runs?taskName=eve-director",
    );
  });

  it("covers control actions, empty runs, log stream, and error branches", async () => {
    const calls: string[] = [];
    const encoder = new TextEncoder();
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
      fetchImpl: (async (input: RequestInfo, init?: RequestInit) => {
        const url = String(input);
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (
          url.endsWith("/restart") ||
          url.endsWith("/stop") ||
          url.includes("/daemon/reload")
        ) {
          return new Response(null, { status: 204 });
        }
        if (url.includes("/runs") && !url.includes("/log/")) {
          return new Response(JSON.stringify({ items: null }), { status: 200 });
        }
        if (url.includes("/log/stream")) {
          if (url.includes("bad-run")) {
            return new Response("nope", { status: 500 });
          }
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode("event: ping\n\n"));
              controller.enqueue(
                encoder.encode("data: line-one\n\ndata: line-two\n\n"),
              );
              controller.close();
            },
          });
          return new Response(stream, { status: 200 });
        }
        if (url.includes("/api/tasks/boom")) {
          return new Response("server error", { status: 500 });
        }
        if (url.includes("/api/tasks/present")) {
          return new Response(
            JSON.stringify({ name: "present", state: "up" }),
            {
              status: 200,
            },
          );
        }
        return new Response("", { status: 200 });
      }) as never,
    });

    await client.startTask("eve-director");
    await client.stopTask("eve-director");
    await client.reload();
    expect(calls.some((call) => call.includes("/restart"))).toBe(true);
    expect(calls.some((call) => call.includes("/stop"))).toBe(true);
    expect(calls.some((call) => call.includes("/daemon/reload"))).toBe(true);

    expect(await client.listRuns("eve-director")).toEqual([]);
    expect(await client.latestRun("eve-director")).toBeNull();
    expect(await client.getTask("present")).toEqual(
      expect.objectContaining({ name: "present" }),
    );
    await expect(client.getTask("boom")).rejects.toThrow(/failed/i);

    const lines: string[] = [];
    for await (const line of client.streamRunLog("good-run")) {
      lines.push(line);
    }
    expect(lines).toEqual(["line-one", "line-two"]);
    await expect(async () => {
      // Exhaust the generator so the rejection surfaces.
      for await (const line of client.streamRunLog("bad-run")) {
        expect(line).toBeDefined();
      }
    }).rejects.toThrow(/log stream failed/i);

    expect(
      client.processStateFor({
        name: "a",
        instances: [{ state: "exited" }],
      }),
    ).toBe("stopped");
    expect(
      client.lastExitCode({
        name: "a",
        instances: [{ exitCode: 9 }],
      }),
    ).toBe(9);
  });
});
