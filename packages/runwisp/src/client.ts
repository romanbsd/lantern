import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import { z } from "zod";
import type { EveFleetProcessState } from "@lantern/contracts";

/**
 * `Run.endReason` values in the pinned RunWisp 1.0 OpenAPI `EndReason` enum. A
 * value outside this set means the supervisor's vocabulary moved, so the caller
 * reports `unknown` instead of guessing at a plausible state.
 */
const KNOWN_END_REASONS = new Set([
  "succeeded",
  "failed",
  "stopped",
  "timeout",
  "crashed",
  "skipped",
  "log_overflow",
  "queue_full",
  "dst_skipped",
  "daemon_stopped",
  "missed",
  "start_failed",
]);

/**
 * `Task.restart` values in the pinned RunWisp 1.0 OpenAPI enum. The field is
 * parsed permissively — one drifted value must not fail the whole task list —
 * so an unrecognized policy maps to `unknown` instead of a guessed state.
 */
const KNOWN_RESTART_POLICIES = new Set(["never", "always", "on_failure"]);

/**
 * End reasons after which RunWisp still restarts a supervised service. The
 * upstream `failures` schema names exactly these as the retry/restart triggers;
 * `start_failed` is handled separately because it means the attempts are spent.
 */
const RESTART_TRIGGERING_END_REASONS = new Set([
  "failed",
  "timeout",
  "crashed",
  "log_overflow",
]);

type RunWispTaskInstance = {
  index?: number | undefined;
  exitCode?: number | null | undefined;
  lastExitCode?: number | null | undefined;
  [key: string]: unknown;
};

export type RunWispTaskSnapshot = {
  name: string;
  /**
   * `task | service` per the pinned OpenAPI enum. Optional because the schema
   * requires only `name` / `manualTrigger` / `runOnStart` / `autostart`, and a
   * value outside the enum parses as absent; `processStateFor` refuses to guess
   * a state in that case.
   */
  kind?: "task" | "service" | undefined;
  description?: string | undefined;
  group?: string | undefined;
  autostart?: boolean | undefined;
  restart?: string | undefined;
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
  exitCode: z.number().int().nullable().optional(),
  lastExitCode: z.number().int().nullable().optional(),
});

const TaskResponseSchema: z.ZodType<RunWispTaskSnapshot> = z.looseObject({
  name: z.string(),
  kind: z.enum(["task", "service"]).optional(),
  description: z.string().optional(),
  group: z.string().optional(),
  autostart: z.boolean().optional(),
  restart: z.string().optional(),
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
  endReason: z.string().optional(),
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
  endReason?: string;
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
    ...(item.endReason !== undefined ? { endReason: item.endReason } : {}),
    ...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
    ...(item.startedAt !== undefined ? { startedAt: item.startedAt } : {}),
    ...(item.endedAt !== undefined ? { endedAt: item.endedAt } : {}),
  };
}

/** Attaches a unit's latest run, the only place its process state lives. */
function withLatestRun(
  task: RunWispTaskSnapshot,
  latest: RunWispRunSnapshot | null,
): RunWispTaskSnapshot {
  if (!latest) return task;
  return {
    ...task,
    lastRun: {
      id: latest.id,
      ...(latest.status !== undefined ? { status: latest.status } : {}),
      ...(latest.endReason !== undefined
        ? { endReason: latest.endReason }
        : {}),
      ...(latest.exitCode !== undefined ? { exitCode: latest.exitCode } : {}),
    },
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
  private readonly ownsDispatcher: boolean;
  private closePromise: Promise<void> | undefined;

  constructor(private readonly options: RunWispClientOptions) {
    this.ownsDispatcher = options.dispatcher === undefined;
    this.dispatcher =
      options.dispatcher ??
      new Agent({ connect: { socketPath: options.socketPath } });
    this.fetchImpl = options.fetchImpl ?? undiciFetch;
  }

  /** Dispose only the connection pool this client created, never a borrowed one. */
  close(): Promise<void> {
    if (!this.ownsDispatcher) return Promise.resolve();
    return (this.closePromise ??= this.dispatcher.close());
  }

  async listTasks(): Promise<readonly RunWispTaskSnapshot[]> {
    const body = TasksResponseSchema.parse(
      await this.requestJson("GET", "/api/tasks"),
    );
    return body.items ?? [];
  }

  /**
   * A unit's definition, with its latest run attached under `lastRun`.
   * `GET /api/tasks/{name}` returns no run history, and `processStateFor`
   * derives the process state from `lastRun`, so reading a task without it
   * would report every unit as `unknown`.
   */
  async getTask(name: string): Promise<RunWispTaskSnapshot | null> {
    let task: RunWispTaskSnapshot;
    try {
      task = TaskResponseSchema.parse(
        await this.requestJson("GET", `/api/tasks/${encodeURIComponent(name)}`),
      );
    } catch (error) {
      if (error instanceof RunWispClientError && error.status === 404) {
        return null;
      }
      throw error;
    }
    return withLatestRun(task, await this.latestRun(name));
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

  /**
   * `GET /api/tasks` returns a unit's definition, never its state: RunWisp 1.0
   * has no task-level `state` field, so the process state has to be derived from
   * the unit's latest run, which `loadEveFleetRuntimeMap` merges in as
   * `lastRun`. `Run.status` is `pending | running | ended`, `Run.endReason`
   * names why it ended, and a service's `restart` policy (upstream default
   * `always`) says whether it comes back.
   */
  processStateFor(task: RunWispTaskSnapshot | null): EveFleetProcessState {
    if (!task) return "absent";
    const run = task.lastRun;
    if (!run) return "unknown";
    const status = run.status?.toLowerCase();
    if (status === "running" || status === "pending") return "running";
    if (status !== "ended") return "unknown";
    const endReason = run.endReason?.toLowerCase();
    if (endReason === "stopped" || endReason === "daemon_stopped") {
      return "stopped";
    }
    // RunWisp marks a unit FATAL once its restart attempts are spent, and that
    // applies to a task as much as to a service.
    if (endReason === "start_failed") return "fatal";
    if (endReason === undefined || !KNOWN_END_REASONS.has(endReason)) {
      return "unknown";
    }
    // Supervision only exists for services, and the parse drops a `kind` that
    // is absent or outside the pinned enum. Guessing "service" there would map
    // a failed task to `restarting`, so refuse instead.
    if (task.kind === "task") return "stopped";
    if (task.kind !== "service") return "unknown";
    const restartPolicy = task.restart?.toLowerCase() ?? "always";
    if (!KNOWN_RESTART_POLICIES.has(restartPolicy)) return "unknown";
    if (RESTART_TRIGGERING_END_REASONS.has(endReason)) {
      // A failure is only terminal when restarts are disabled.
      return restartPolicy === "never" ? "fatal" : "restarting";
    }
    return restartPolicy === "always" ? "restarting" : "stopped";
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
    let response: Awaited<ReturnType<typeof undiciFetch>>;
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
