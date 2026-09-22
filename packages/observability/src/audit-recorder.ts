import { currentLogContext, type LogContext } from "./context.js";
import type {
  AuditEventInput,
  AuditLevel,
  AuditRecorder,
  AuditRecorderEvent,
  AuditSink,
} from "./audit.js";
import type { LanternLogger } from "./logger.js";
import { normalizeError, sanitizeForLogging } from "./sanitize.js";

export function createAuditRecorder(options: {
  audit: AuditSink | undefined;
  logger: LanternLogger;
  service: string;
}): AuditRecorder {
  return async (event) => {
    const input = auditEventFromContext(options.service, event);
    const level: AuditLevel = input.level ?? "info";
    // Operational stream mirrors durable audit so audited mutations are
    // visible in stdout/aggregators even when the audit sink is absent.
    options.logger[level](logFieldsFromAudit(input), input.message);

    if (!options.audit) return;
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

function logFieldsFromAudit(input: AuditEventInput): Record<string, unknown> {
  const metadata = sanitizeForLogging(input.metadata ?? {});
  return {
    eventType: input.eventType,
    ...(input.companyId != null ? { companyId: input.companyId } : {}),
    ...(input.applicationId != null
      ? { applicationId: input.applicationId }
      : {}),
    ...(input.runId != null ? { runId: input.runId } : {}),
    ...(input.actor ? { actor: input.actor } : {}),
    ...(input.requestId != null ? { requestId: input.requestId } : {}),
    ...(input.traceId != null ? { traceId: input.traceId } : {}),
    ...(input.correlationId != null
      ? { correlationId: input.correlationId }
      : {}),
    ...(input.source != null ? { source: input.source } : {}),
    ...(metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {}),
  };
}
