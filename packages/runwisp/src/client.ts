import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import { z } from "zod";
import type { EveFleetProcessState } from "@lantern/contracts";

type RunWispTaskInstance = {
  index?: number | undefined;
  status?: string | undefined;
  state?: string | undefined;
  exitCode?: number | null | undefined;
  lastExitCode?: number | null | undefined;
  [key: string]: unknown;
};

export type RunWispTaskSnapshot = {
  name: string;
  kind?: "task" | "service" | undefined;
  description?: string | undefined;
  group?: string | undefined;
  autostart?: boolean | undefined;
  status?: string | undefined;
  state?: string | undefined;
  instances?: RunWispTaskInstance[] | number | null | undefined;
  lastRun?:
    | {
        id?: string | undefined;
        status?: string | undefined;
        exitCode?: number | null | undefined;
        endReason?: string | undefined;
        [key: string]: unknown;
      }
    | null
    | undefined;
  [key: string]: unknown;
};

const TaskInstanceSchema: z.ZodType<RunWispTaskInstance> = z.looseObject({
  index: z.number().int().optional(),
  status: z.string().optional(),
  state: z.string().optional(),
  exitCode: z.number().int().nullable().optional(),
  lastExitCode: z.number().int().nullable().optional(),
});

const TaskResponseSchema: z.ZodType<RunWispTaskSnapshot> = z.looseObject({
  name: z.string(),
  kind: z.enum(["task", "service"]).optional(),
  description: z.string().optional(),
  group: z.string().optional(),
  autostart: z.boolean().optional(),
  status: z.string().optional(),
  state: z.string().optional(),
  instances: z
    .union([z.array(TaskInstanceSchema), z.number().int().nonnegative()])
    .nullable()
    .optional(),
  lastRun: z
    .looseObject({
      id: z.string().optional(),
      status: z.string().optional(),
      exitCode: z.number().int().nullable().optional(),
      endReason: z.string().optional(),
    })
    .nullable()
    .optional(),
});

const TasksResponseSchema = z.looseObject({
  items: z.array(TaskResponseSchema).nullable(),
});

const RunListItemSchema = z.looseObject({
  id: z.string(),
  taskName: z.string().optional(),
  status: z.string().optional(),
  exitCode: z.number().int().nullable().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().nullable().optional(),
});

const RunsListSchema = z.looseObject({
  items: z.array(RunListItemSchema).nullable().optional(),
});

export type RunWispRunSnapshot = {
  id: string;
  taskName?: string;
  status?: string;
  exitCode?: number | null;
  startedAt?: string;
  endedAt?: string | null;
};

/**
 * RunWisp 1.0 removed `GET /api/tasks/{taskName}/runs`; runs are listed through
 * `GET /api/runs` filtered by `taskName`.
 */
function runsPath(
  taskName: string,
  params: Record<string, string> = {},
): string {
  const query = new URLSearchParams({ taskName, ...params });
  return `/api/runs?${query.toString()}`;
}

function toRunSnapshot(
  item: z.infer<typeof RunListItemSchema>,
): RunWispRunSnapshot {
  return {
    id: item.id,
    ...(item.taskName !== undefined ? { taskName: item.taskName } : {}),
    ...(item.status !== undefined ? { status: item.status } : {}),
    ...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
    ...(item.startedAt !== undefined ? { startedAt: item.startedAt } : {}),
    ...(item.endedAt !== undefined ? { endedAt: item.endedAt } : {}),
  };
}

export class RunWispClientError extends Error {
  override readonly name = "RunWispClientError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export type RunWispClientOptions = {
  /** Absolute path to RunWisp control socket. */
  socketPath: string;
  fetchImpl?: typeof undiciFetch;
  dispatcher?: Dispatcher;
};

/**
 * Typed wrapper around the RunWisp 1.0 REST API over the local Unix control
 * socket. Socket requests are authenticated by SO_PEERCRED (same UID) — no
 * password.
 */
export class RunWispUnixClient {
  private readonly dispatcher: Dispatcher;
  private readonly fetchImpl: typeof undiciFetch;

  constructor(private readonly options: RunWispClientOptions) {
    this.dispatcher =
      options.dispatcher ??
      new Agent({ connect: { socketPath: options.socketPath } });
    this.fetchImpl = options.fetchImpl ?? undiciFetch;
  }

  async listTasks(): Promise<readonly RunWispTaskSnapshot[]> {
    const body = TasksResponseSchema.parse(
      await this.requestJson("GET", "/api/tasks"),
    );
    return body.items ?? [];
  }

  async getTask(name: string): Promise<RunWispTaskSnapshot | null> {
    try {
      return TaskResponseSchema.parse(
        await this.requestJson("GET", `/api/tasks/${encodeURIComponent(name)}`),
      );
    } catch (error) {
      if (error instanceof RunWispClientError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  async restartTask(name: string): Promise<void> {
    await this.requestJson(
      "POST",
      `/api/tasks/${encodeURIComponent(name)}/restart`,
    );
  }

  async stopTask(name: string): Promise<void> {
    await this.requestJson(
      "POST",
      `/api/tasks/${encodeURIComponent(name)}/stop`,
    );
  }

  async startTask(name: string): Promise<void> {
    // Services use restart to bring an autostart=false or stopped instance up.
    await this.restartTask(name);
  }

  async reload(): Promise<void> {
    await this.requestJson("POST", "/api/daemon/reload");
  }

  async listRuns(taskName: string): Promise<readonly RunWispRunSnapshot[]> {
    const body = RunsListSchema.parse(
      await this.requestJson("GET", runsPath(taskName)),
    );
    return (body.items ?? []).map(toRunSnapshot);
  }

  /** Most recent run for a task, using an explicit server-side sort. */
  async latestRun(taskName: string): Promise<RunWispRunSnapshot | null> {
    const body = RunsListSchema.parse(
      await this.requestJson(
        "GET",
        runsPath(taskName, {
          limit: "1",
          sortField: "createdAt",
          sortDirection: "desc",
        }),
      ),
    );
    const item = body.items?.[0];
    return item ? toRunSnapshot(item) : null;
  }

  async *streamRunLog(
    runId: string,
    signal?: AbortSignal,
  ): AsyncGenerator<string, void, void> {
    const response = await this.fetchImpl(
      `http://runwisp.local/api/runs/${encodeURIComponent(runId)}/log/stream`,
      {
        method: "GET",
        dispatcher: this.dispatcher,
        ...(signal !== undefined ? { signal } : {}),
      },
    );
    if (!response.ok || !response.body) {
      throw new RunWispClientError(
        `RunWisp log stream failed with status ${String(response.status)}`,
        response.status,
      );
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const result: { done: boolean; value?: Uint8Array } =
          await reader.read();
        if (result.done) break;
        const chunk = result.value;
        if (!(chunk instanceof Uint8Array)) continue;
        buffer += decoder.decode(chunk, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? "";
        for (const part of chunks) {
          const dataLines = part
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice("data:".length).trimStart());
          if (dataLines.length > 0) yield dataLines.join("\n");
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  processStateFor(task: RunWispTaskSnapshot | null): EveFleetProcessState {
    if (!task) return "absent";
    const instance = Array.isArray(task.instances)
      ? task.instances[0]
      : undefined;
    const raw = (
      task.state ??
      task.status ??
      instance?.state ??
      instance?.status ??
      task.lastRun?.status ??
      ""
    ).toLowerCase();
    if (raw.includes("fatal")) return "fatal";
    if (raw.includes("restart")) return "restarting";
    if (raw.includes("run") || raw.includes("up") || raw.includes("active")) {
      return "running";
    }
    if (raw.includes("stop") || raw.includes("exited")) return "stopped";
    return "unknown";
  }

  lastExitCode(task: RunWispTaskSnapshot | null): number | null {
    if (!task) return null;
    const instance = Array.isArray(task.instances)
      ? task.instances[0]
      : undefined;
    return (
      task.lastRun?.exitCode ??
      instance?.lastExitCode ??
      instance?.exitCode ??
      null
    );
  }

  private async requestJson(method: string, path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`http://runwisp.local${path}`, {
        method,
        dispatcher: this.dispatcher,
        headers: { accept: "application/json" },
      });
    } catch (error) {
      throw new RunWispClientError(
        `RunWisp supervisor unreachable at ${this.options.socketPath}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
    if (!response.ok) {
      const text = await response.text();
      throw new RunWispClientError(
        `RunWisp ${method} ${path} failed: ${text.slice(0, 500)}`,
        response.status,
      );
    }
    if (response.status === 204) return null;
    const text = await response.text();
    if (!text) return null;
    return JSON.parse(text) as unknown;
  }
}
