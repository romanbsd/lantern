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

// Mirrors deploy/docker/nginx.conf's $lantern_logged_path map: redacts raw
// Chatwoot conversation/message ids from a support-investigation path even
// when Express never matched a route (rejected before routing by
// requireTrustedOrigin/requireOperator, or a malformed URL), since
// request.route is only set after successful route matching.
// Express routing is case-insensitive by default (no `case sensitive
// routing` setting is enabled), so a mixed-case path can still reach the
// route; these fallback patterns must match regardless of case too, or a
// request rejected before routing (e.g. by requireTrustedOrigin) with a
// mixed-case path would log its raw provider ids unredacted.
// Neither pattern anchors immediately after the id segment(s) it redacts:
// a malformed path with extra trailing segments (e.g.
// ".../conversations/555/messages/90210/extra", which never matches an
// actual route) must still have its ids redacted rather than falling
// through to the raw, unmatched path. Trailing segments beyond the known
// route shape are dropped rather than logged, since they are unexpected
// and may themselves carry sensitive data.
const supportInvestigationConversationAndMessage =
  /^(\/api\/applications\/[^/]+\/support-investigation\/connections\/[^/]+\/endpoints\/[^/]+\/conversations)\/[^/]+\/messages\/[^/]+(?:\/.*)?$/i;
const supportInvestigationConversation =
  /^(\/api\/applications\/[^/]+\/support-investigation\/connections\/[^/]+\/endpoints\/[^/]+\/conversations)\/[^/]+(?:\/.*)?$/i;

function redactUnmatchedPath(path: string): string {
  // Auth reset tokens can be path segments, even on rejected/malformed URLs.
  // Decode only for classification; never log the decoded or malformed input.
  let decoded = path;
  for (let round = 0; round < 2; round += 1) {
    if (/^\/api\/auth(?:\/|$)/i.test(decoded)) return "/api/auth/:redacted";
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      break;
    }
  }
  if (/^\/api\/auth(?:\/|$)/i.test(decoded)) return "/api/auth/:redacted";
  const withMessage = supportInvestigationConversationAndMessage.exec(path);
  if (withMessage)
    return `${withMessage[1] ?? ""}/:externalConversationId/messages/:externalMessageId`;
  const withConversation = supportInvestigationConversation.exec(path);
  if (withConversation)
    return `${withConversation[1] ?? ""}/:externalConversationId`;
  return path;
}

// Express's router resets req.baseUrl to its pre-mount value once a nested
// router's dispatch unwinds via next()/next(err) (e.g. after an async
// handler throws, which Express 5 auto-catches into next(err)) but NOT when
// a terminal handler ends the response without ever calling next(). So
// `request.baseUrl + request.route.path` is only reliable on the success
// path; on an error path it silently loses the mount prefix. Capture the
// full templated path the instant req.route is assigned (still correct at
// that point, before any later unwind can reset baseUrl) via the route-
// interception below, and prefer that captured value here.
const capturedTemplatedPaths = new WeakMap<object, string>();

// Uses the matched route's parameter template (e.g. ".../:externalMessageId")
// rather than the resolved request path, so raw path segments that carry
// external/provider identifiers (Chatwoot conversation/message ids, etc.)
// never reach telemetry spans or logs.
export function templatedPath(
  request: Pick<Parameters<RequestHandler>[0], "path" | "baseUrl"> & {
    route?: unknown;
  },
): string {
  const redacted = redactUnmatchedPath(request.path);
  if (redacted === "/api/auth/:redacted") return redacted;
  const captured = capturedTemplatedPaths.get(request);
  if (captured) return captured;
  const routePath = (request.route as { path?: string } | undefined)?.path;
  return typeof routePath === "string"
    ? request.baseUrl + routePath
    : redactUnmatchedPath(request.path);
}

export function requestLogging(logger: LanternLogger): RequestHandler {
  return (request, response, next) => {
    // Intercept req.route's assignment so the templated path is captured at
    // the moment Express matches a route, before a nested router's dispatch
    // can later reset req.baseUrl on an error unwind. See
    // capturedTemplatedPaths above.
    let matchedRoute: unknown;
    Object.defineProperty(request, "route", {
      configurable: true,
      enumerable: true,
      get: () => matchedRoute,
      set: (value: { path?: string } | undefined) => {
        matchedRoute = value;
        if (typeof value?.path === "string")
          capturedTemplatedPaths.set(request, request.baseUrl + value.path);
      },
    });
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
        const path = templatedPath(request);
        telemetrySpan.setAttribute("url.path", path);
        const fields = {
          eventType: "http.request.completed",
          method: request.method,
          path: path.slice(0, 2_048),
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
