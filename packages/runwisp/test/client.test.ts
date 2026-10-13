import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Agent } from "undici";
import { RunWispUnixClient, type RunWispClientOptions } from "../src/client.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("RunWispUnixClient", () => {
  it("does not close an injected connection pool owned by its caller", async () => {
    const dispatcher = new Agent();
    const close = vi.spyOn(dispatcher, "close");
    try {
      const options: RunWispClientOptions = {
        socketPath: "/tmp/lantern-borrowed.sock",
        dispatcher,
      };
      const client = new RunWispUnixClient(options);
      await client.close();
      delete options.dispatcher;
      await client.close();
      expect(close).not.toHaveBeenCalled();
    } finally {
      await dispatcher.close();
      close.mockRestore();
    }
  });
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
              restart: "always",
              instances: 1,
              lastRun: { status: "running", exitCode: null },
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve, reject) => {
      server.listen(socketPath, () => resolve());
      server.on("error", reject);
    });
    const client = new RunWispUnixClient({ socketPath });
    try {
      const tasks = await client.listTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.instances).toBe(1);
      expect(client.processStateFor(tasks[0]!)).toBe("running");
      await client.close();
      await expect(client.listTasks()).rejects.toThrow(/unreachable/i);
    } finally {
      await client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("surfaces supervisor-unreachable errors", async () => {
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-missing-runwisp.sock",
    });
    await expect(client.listTasks()).rejects.toThrow(/unreachable/i);
  });

  it("maps process states from the run lifecycle the supervisor actually reports", () => {
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
    });
    const cases: readonly (readonly [
      string,
      Parameters<typeof client.processStateFor>[0],
      string,
    ])[] = [
      ["no task in the supervisor", null, "absent"],
      // GET /api/tasks returns a definition with no state field, so the process
      // state comes from the unit's latest run (Run.status + Run.endReason).
      [
        "declared with no recorded run",
        { name: "eve-director", kind: "service", autostart: false },
        "unknown",
      ],
      [
        "running",
        {
          name: "eve-director",
          kind: "service",
          restart: "always",
          lastRun: { status: "running" },
        },
        "running",
      ],
      [
        "pending",
        {
          name: "eve-director",
          kind: "service",
          restart: "always",
          lastRun: { status: "pending" },
        },
        "running",
      ],
      [
        "stopped by an operator",
        {
          name: "eve-director",
          kind: "service",
          restart: "always",
          lastRun: { status: "ended", endReason: "stopped" },
        },
        "stopped",
      ],
      [
        "stopped by daemon shutdown",
        {
          name: "eve-director",
          kind: "service",
          lastRun: { status: "ended", endReason: "daemon_stopped" },
        },
        "stopped",
      ],
      [
        "supervisor exhausted its restart attempts",
        {
          name: "eve-director",
          kind: "service",
          restart: "always",
          lastRun: { status: "ended", endReason: "start_failed" },
        },
        "fatal",
      ],
      [
        "failed with a restart policy",
        {
          name: "eve-director",
          kind: "service",
          restart: "always",
          lastRun: { status: "ended", endReason: "failed", exitCode: 1 },
        },
        "restarting",
      ],
      [
        "failed with restart disabled",
        {
          name: "eve-director",
          kind: "service",
          restart: "never",
          lastRun: { status: "ended", endReason: "crashed" },
        },
        "fatal",
      ],
      [
        "clean exit on a restart-never service",
        {
          name: "eve-director",
          kind: "service",
          restart: "never",
          lastRun: { status: "ended", endReason: "succeeded" },
        },
        "stopped",
      ],
      [
        "clean exit on a restart-on-failure service",
        {
          name: "eve-director",
          kind: "service",
          restart: "on_failure",
          lastRun: { status: "ended", endReason: "succeeded" },
        },
        "stopped",
      ],
      [
        "clean exit on a restart-always service",
        {
          name: "eve-director",
          kind: "service",
          restart: "always",
          lastRun: { status: "ended", endReason: "succeeded" },
        },
        "restarting",
      ],
      [
        "missed tick is not a restart trigger",
        {
          name: "probe",
          kind: "task",
          lastRun: { status: "ended", endReason: "missed" },
        },
        "stopped",
      ],
      [
        "failed task",
        {
          name: "probe",
          kind: "task",
          lastRun: { status: "ended", endReason: "failed", exitCode: 7 },
        },
        "stopped",
      ],
      [
        "timed-out task",
        {
          name: "probe",
          kind: "task",
          lastRun: { status: "ended", endReason: "timeout" },
        },
        "stopped",
      ],
      [
        "unrecognized run status",
        { name: "eve-director", lastRun: { status: "quantum" } },
        "unknown",
      ],
      [
        "unrecognized end reason",
        {
          name: "eve-director",
          kind: "service",
          restart: "always",
          lastRun: { status: "ended", endReason: "preempted" },
        },
        "unknown",
      ],
      [
        "ended with no recorded end reason",
        {
          name: "eve-director",
          kind: "service",
          restart: "always",
          lastRun: { status: "ended" },
        },
        "unknown",
      ],
      [
        "task that failed to start is still fatal",
        {
          name: "probe",
          kind: "task",
          lastRun: { status: "ended", endReason: "start_failed" },
        },
        "fatal",
      ],
      [
        "absent kind is refused rather than guessed as a service",
        {
          name: "eve-director",
          restart: "always",
          lastRun: { status: "ended", endReason: "failed" },
        },
        "unknown",
      ],
      [
        "failed service without a restart policy uses the always default",
        {
          name: "eve-director",
          kind: "service",
          lastRun: { status: "ended", endReason: "failed" },
        },
        "restarting",
      ],
      [
        "clean exit on a service without a restart policy uses the always default",
        {
          name: "eve-director",
          kind: "service",
          lastRun: { status: "ended", endReason: "succeeded" },
        },
        "restarting",
      ],
      [
        "unrecognized restart policy",
        {
          name: "eve-director",
          kind: "service",
          restart: "sometimes",
          lastRun: { status: "ended", endReason: "succeeded" },
        },
        "unknown",
      ],
      [
        "restart policy compared case-insensitively",
        {
          name: "eve-director",
          kind: "service",
          restart: "ALWAYS",
          lastRun: { status: "ended", endReason: "succeeded" },
        },
        "restarting",
      ],
    ];
    for (const [label, task, expected] of cases) {
      expect(client.processStateFor(task), label).toBe(expected);
    }
  });

  it("maps process states for payloads recorded from a live RunWisp daemon", () => {
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
    });
    // Shapes captured from `runwisp` 1.0.1 over its control socket:
    // a running service, a service left FATAL after exhausting restart
    // attempts, a service done after a clean exit, and finished tasks.
    const snapshots = [
      {
        name: "longrunner",
        kind: "service",
        restart: "always",
        autostart: true,
        instances: 1,
        lastRun: { status: "running" },
        expected: "running",
      },
      {
        name: "dead",
        kind: "service",
        restart: "always",
        autostart: true,
        instances: 1,
        lastRun: {
          id: "01M3C9RDTXQB2NQSDPNDHTEA84",
          status: "ended",
          endReason: "start_failed",
          exitCode: 1,
        },
        expected: "fatal",
      },
      {
        name: "succeeds",
        kind: "service",
        restart: "on_failure",
        autostart: true,
        instances: 1,
        lastRun: {
          status: "ended",
          endReason: "succeeded",
          exitCode: 0,
        },
        expected: "stopped",
      },
      {
        name: "oneshot",
        kind: "task",
        autostart: false,
        lastRun: {
          status: "ended",
          endReason: "succeeded",
          exitCode: 0,
        },
        expected: "stopped",
      },
      {
        name: "stopper",
        kind: "task",
        autostart: false,
        lastRun: {
          status: "ended",
          endReason: "stopped",
          exitCode: -1,
        },
        expected: "stopped",
      },
    ] as const;
    for (const { expected, ...task } of snapshots) {
      expect(client.processStateFor(task), task.name).toBe(expected);
    }
    // A service declared with autostart disabled has no run history at all.
    expect(
      client.processStateFor({
        name: "never",
        kind: "service",
        restart: "always",
        autostart: false,
      }),
    ).toBe("unknown");
  });

  it("maps exit codes from task snapshots", () => {
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
    });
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

  it("attaches the latest run when reading a single task", async () => {
    const client = new RunWispUnixClient({
      socketPath: "/tmp/lantern-unused-runwisp.sock",
      fetchImpl: (async (input: RequestInfo) => {
        const url = String(input);
        if (url.includes("/api/tasks/eve-dead")) {
          // The single-task endpoint returns a definition with no run history.
          return new Response(
            JSON.stringify({
              name: "eve-dead",
              kind: "service",
              restart: "always",
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "run-dead",
                taskName: "eve-dead",
                status: "ended",
                endReason: "start_failed",
                exitCode: 1,
              },
            ],
          }),
          { status: 200 },
        );
      }) as never,
    });

    const task = await client.getTask("eve-dead");
    expect(task?.lastRun).toEqual({
      id: "run-dead",
      status: "ended",
      endReason: "start_failed",
      exitCode: 1,
    });
    // Without the merge the state would read `unknown` for every unit.
    expect(client.processStateFor(task)).toBe("fatal");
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
                status: "ended",
                endReason: "start_failed",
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
        status: "ended",
        endReason: "start_failed",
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
            JSON.stringify({
              name: "present",
              kind: "service",
              restart: "always",
              lastRun: { status: "running" },
            }),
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
        kind: "service",
        lastRun: { status: "ended", endReason: "stopped" },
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
