import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const modulePath = join(
  dirname(require.resolve("eve/package.json")),
  "dist/src/internal/nitro/host/sandbox-shutdown-plugin.js",
);
const loaded: unknown = await import(pathToFileURL(modulePath).href);
const { runSandboxShutdown, installSandboxShutdownHandlers } = loaded as {
  runSandboxShutdown: (
    log: (message: string) => void,
    closeWorld?: () => void | Promise<void>,
  ) => Promise<void>;
  installSandboxShutdownHandlers: (input: {
    log: (message: string) => void;
    process: {
      env: Record<string, string>;
      once: (event: string, listener: () => void) => void;
      exit: (code?: number) => void;
    };
    nitroApp: {
      hooks: { hook: (name: string, callback: () => Promise<void>) => void };
    };
  }) => void;
};
const runtimeLoaded: unknown = await import(
  pathToFileURL(
    join(
      dirname(require.resolve("eve/package.json")),
      "dist/src/internal/workflow/runtime.js",
    ),
  ).href
);
const runtime = runtimeLoaded as { setWorld: (world: unknown) => void };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("pinned Eve Workflow shutdown patch", () => {
  it("closes the installed world once across concurrent signal and close hooks before exit", async () => {
    vi.stubEnv("EVE_DEV", undefined);
    vi.stubEnv("VERCEL_ENV", undefined);
    const keys = [
      "cache",
      "stubbedCache",
      "cachePromise",
      "stubbedCachePromise",
    ].map((name) => Symbol.for(`@workflow/world//${name}`));
    const previous = keys.map((key) => ({
      key,
      present: Reflect.has(globalThis, key),
      value: Reflect.get(globalThis, key) as unknown,
    }));
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const close = vi.fn(() => pending);
    const log = vi.fn();
    const exit = vi.fn();
    const signals = new Map<string, () => void>();
    let closeHook!: () => Promise<void>;
    try {
      runtime.setWorld({ specVersion: 8, close });
      installSandboxShutdownHandlers({
        log,
        process: {
          env: {},
          once: (event, listener) => {
            signals.set(event, listener);
          },
          exit,
        },
        nitroApp: {
          hooks: {
            hook: (_name, callback) => {
              closeHook = callback;
            },
          },
        },
      });
      signals.get("SIGTERM")?.();
      const closed = closeHook();
      await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
      expect(exit).not.toHaveBeenCalled();
      release();
      await closed;
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(143));
      expect(close).toHaveBeenCalledTimes(1);
      expect(log).not.toHaveBeenCalled();
    } finally {
      for (const entry of previous) {
        if (entry.present) Reflect.set(globalThis, entry.key, entry.value);
        else Reflect.deleteProperty(globalThis, entry.key);
      }
    }
  });
  it("does not finish shutdown while Workflow closure is pending", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const closeWorld = vi.fn(() => pending);
    const log = vi.fn();
    const exited = vi.fn();
    const shutdown = runSandboxShutdown(log, closeWorld).then(exited);
    await vi.waitFor(() => expect(closeWorld).toHaveBeenCalledTimes(1));
    expect(exited).not.toHaveBeenCalled();
    release();
    await shutdown;
    expect(exited).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
  });
  it("logs closure faults without leaking their credential-bearing message", async () => {
    const log = vi.fn();
    await runSandboxShutdown(log, () => {
      const failure = new Error("secret-database-password");
      failure.name = "secret-error-name";
      throw failure;
    });
    expect(log).toHaveBeenCalledWith("eve: workflow shutdown failed");
    expect(JSON.stringify(log.mock.calls)).not.toContain(
      "secret-database-password",
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-error-name");
  });
  it("retains the existing bounded shutdown and reports a hung world", async () => {
    vi.useFakeTimers();
    const log = vi.fn();
    const shutdown = runSandboxShutdown(log, () => new Promise<void>(() => {}));
    await vi.advanceTimersByTimeAsync(15_000);
    await shutdown;
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("shutdown timed out"),
    );
  });
});
