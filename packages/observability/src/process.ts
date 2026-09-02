import type { Server } from "node:http";
import type { LanternLogger } from "./logger.js";
import { normalizeError } from "./sanitize.js";

export type CleanupStep = {
  eventType: string;
  message: string;
  run(): Promise<void>;
};

export async function runCleanupSteps(
  logger: LanternLogger,
  steps: readonly CleanupStep[],
): Promise<number> {
  let failureCount = 0;
  for (const step of steps) {
    try {
      await step.run();
    } catch (error) {
      failureCount += 1;
      logger.error(
        { err: normalizeError(error), eventType: step.eventType },
        step.message,
      );
    }
  }
  return failureCount;
}

export function listenHttpServer(
  server: Server,
  port: number,
  host: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

export function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

export interface ProcessEventTarget {
  exitCode?: number;
  once(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  once(
    event: "uncaughtException" | "unhandledRejection",
    listener: (error: unknown) => void,
  ): unknown;
}

type ScheduledTimer = { unref(): unknown };

export function installProcessLifecycle(options: {
  logger: LanternLogger;
  serviceName: string;
  shutdown(reason: string): Promise<void>;
  graceMs?: number;
  target?: ProcessEventTarget;
  schedule?: (callback: () => void, delayMs: number) => ScheduledTimer;
  exit?: (code: number) => never;
}): { forceExit(): void } {
  const target = options.target ?? process;
  const schedule: (callback: () => void, delayMs: number) => ScheduledTimer =
    options.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const graceMs = options.graceMs ?? 10_000;
  let forceExitScheduled = false;

  const forceExit = () => {
    if (forceExitScheduled) return;
    forceExitScheduled = true;
    schedule(() => {
      options.logger.error(
        { eventType: "process.force_exit" },
        "Forcing process exit after fatal error",
      );
      exit(1);
    }, graceMs).unref();
  };

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    target.once(signal, () => void options.shutdown(signal));
  }
  const installFatalHandler = (
    kind: "uncaughtException" | "unhandledRejection",
  ) => {
    target.once(kind, (error) => {
      options.logger.fatal(
        {
          err: normalizeError(error),
          eventType:
            kind === "uncaughtException"
              ? "process.uncaught_exception"
              : "process.unhandled_rejection",
        },
        `${kind === "uncaughtException" ? "Uncaught exception" : "Unhandled promise rejection"}; shutting down ${options.serviceName}`,
      );
      target.exitCode = 1;
      void options.shutdown(kind);
      forceExit();
    });
  };
  installFatalHandler("uncaughtException");
  installFatalHandler("unhandledRejection");
  return { forceExit };
}
