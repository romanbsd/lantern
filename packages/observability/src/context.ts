import { AsyncLocalStorage } from "node:async_hooks";

export type LogContext = {
  requestId?: string;
  traceId?: string;
  spanId?: string;
  correlationId?: string;
  companyId?: string;
  applicationId?: string;
  runId?: string;
  jobId?: string;
  actorId?: string;
  actorKind?: "human" | "agent" | "service" | "system";
};

const storage = new AsyncLocalStorage<LogContext>();

export function currentLogContext(): Readonly<LogContext> {
  return storage.getStore() ?? {};
}

export function withLogContext<T>(context: LogContext, operation: () => T): T {
  return storage.run({ ...currentLogContext(), ...context }, operation);
}

export function enrichLogContext(context: LogContext): void {
  const current = storage.getStore();
  if (current) Object.assign(current, context);
}
