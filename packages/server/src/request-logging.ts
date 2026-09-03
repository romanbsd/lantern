import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import {
  addTelemetryCounter,
  recordTelemetryHistogram,
  startTelemetrySpan,
  withLogContext,
  type LanternLogger,
  type LogContext,
} from "@lantern/observability";

const safeRequestId = /^[A-Za-z0-9._:-]{8,128}$/;
const traceParent = /^00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})$/i;

export function requestLogging(logger: LanternLogger): RequestHandler {
  return (request, response, next) => {
    const startedAt = process.hrtime.bigint();
    const suppliedRequestId = request.header("x-request-id");
    const requestId =
      suppliedRequestId && safeRequestId.test(suppliedRequestId)
        ? suppliedRequestId
        : randomUUID();
    const suppliedCorrelationId = request.header("x-correlation-id");
    const incomingTrace = traceParent.exec(request.header("traceparent") ?? "");
    const incomingTraceId = incomingTrace?.[1];
    const incomingSpanId = incomingTrace?.[2];
    const incomingTraceFlags = incomingTrace?.[3];
    const telemetrySpan = startTelemetrySpan(
      "lantern.http.request",
      {
        "http.request.method": request.method,
        "url.path": request.path,
      },
      incomingTraceId && incomingSpanId && incomingTraceFlags
        ? {
            traceId: incomingTraceId,
            spanId: incomingSpanId,
            traceFlags: Number.parseInt(incomingTraceFlags, 16),
          }
        : undefined,
    );
    const context: LogContext = {
      requestId,
      traceId: telemetrySpan.traceId ?? incomingTraceId ?? requestId,
      ...(telemetrySpan.spanId ? { spanId: telemetrySpan.spanId } : {}),
      correlationId:
        suppliedCorrelationId && safeRequestId.test(suppliedCorrelationId)
          ? suppliedCorrelationId
          : requestId,
    };
    response.setHeader("X-Request-Id", requestId);

    withLogContext(context, () => {
      let completed = false;
      const logCompletion = (aborted: boolean) => {
        if (completed) return;
        completed = true;
        const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        const fields = {
          eventType: "http.request.completed",
          method: request.method,
          path: request.path.slice(0, 2_048),
          statusCode: response.statusCode,
          durationMs: Math.round(durationMs * 100) / 100,
          aborted,
          remoteAddress: request.ip,
          userAgent: request.header("user-agent")?.slice(0, 512),
        };
        addTelemetryCounter("lantern_http_requests_total", 1, {
          method: request.method,
          status_code: response.statusCode,
        });
        recordTelemetryHistogram(
          "lantern_http_request_duration_milliseconds",
          durationMs,
          { method: request.method, status_code: response.statusCode },
        );
        telemetrySpan.end(
          aborted || response.statusCode >= 500
            ? new Error(
                `HTTP request failed with ${String(response.statusCode)}`,
              )
            : undefined,
        );
        if (aborted || response.statusCode >= 500) {
          logger.error(fields, "HTTP request failed");
        } else if (response.statusCode >= 400) {
          logger.warn(fields, "HTTP request rejected");
        } else {
          logger.info(fields, "HTTP request completed");
        }
      };
      response.once("finish", () => logCompletion(false));
      response.once("close", () => logCompletion(!response.writableEnded));
      next();
    });
  };
}
