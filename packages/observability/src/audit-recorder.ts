import { currentLogContext, type LogContext } from "./context.js";
import type {
  AuditEventInput,
  AuditRecorder,
  AuditRecorderEvent,
  AuditSink,
} from "./audit.js";
import type { LanternLogger } from "./logger.js";
import { normalizeError } from "./sanitize.js";

export function createAuditRecorder(options: {
  audit: AuditSink | undefined;
  logger: LanternLogger;
  service: string;
}): AuditRecorder {
  return async (event) => {
    if (!options.audit) return;
    const input = auditEventFromContext(options.service, event);
    try {
      await options.audit.record(input);
    } catch (error) {
      options.logger.error(
        {
          err: normalizeError(error),
          eventType: "audit.write_failed",
          auditEventType: event.eventType,
        },
        "Failed to persist audit event",
      );
    }
  };
}

function auditEventFromContext(
  service: string,
  event: AuditRecorderEvent,
  context: Readonly<LogContext> = currentLogContext(),
): AuditEventInput {
  const actor =
    event.actor ??
    (context.actorKind && context.actorId
      ? {
          kind: context.actorKind,
          id: context.actorId,
        }
      : undefined);
  return {
    service,
    ...event,
    ...(event.companyId === undefined && context.companyId
      ? { companyId: context.companyId }
      : {}),
    ...(event.applicationId === undefined && context.applicationId
      ? { applicationId: context.applicationId }
      : {}),
    ...(event.runId === undefined && context.runId
      ? { runId: context.runId }
      : {}),
    ...(actor ? { actor } : {}),
    ...(event.requestId === undefined && context.requestId
      ? { requestId: context.requestId }
      : {}),
    ...(event.traceId === undefined && context.traceId
      ? { traceId: context.traceId }
      : {}),
    ...(event.correlationId === undefined && context.correlationId
      ? { correlationId: context.correlationId }
      : {}),
  };
}
