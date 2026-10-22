import { normalizeError } from "@lantern/observability";
import type { Endpoint, PayloadHandler } from "payload";

type Fetch = typeof fetch;

export function createLanternAgentsEndpoints(options: {
  lanternUrl: string;
  secret: string;
  serviceId: string;
  payloadOrigin: string;
  fetchImpl?: Fetch;
}): Endpoint[] {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseHeaders = {
    authorization: `Bearer ${options.secret}`,
    "x-lantern-service-id": options.serviceId,
  };

  function guard(request: Parameters<PayloadHandler>[0]): Response | null {
    if (!request.user) {
      request.payload.logger.warn(
        { eventType: "payload.agents.unauthorized" },
        "Rejected unauthenticated Payload agent read",
      );
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    // Browsers omit Origin on same-origin GET. Sec-Fetch-Site still marks
    // those reads. A present Origin must match; a missing one is trusted
    // only for same-origin or user-initiated fetches.
    const trusted =
      origin === options.payloadOrigin ||
      (origin === null && (site === "same-origin" || site === "none"));
    if (!trusted) {
      request.payload.logger.warn(
        { eventType: "payload.agents.untrusted_origin", origin, site },
        "Rejected Payload agent read from untrusted origin",
      );
      return Response.json({ error: "untrusted_origin" }, { status: 403 });
    }
    return null;
  }

  function agentKey(request: Parameters<PayloadHandler>[0]): string {
    const params = request.routeParams as
      Record<string, string | string[] | undefined> | undefined;
    const raw = params?.key;
    if (Array.isArray(raw)) return raw[0] ?? "";
    return raw ?? "";
  }

  function makeGetHandler(buildPath: (key: string) => string): PayloadHandler {
    return async (request) => {
      const denial = guard(request);
      if (denial) return denial;

      const target = new URL(buildPath(agentKey(request)), options.lanternUrl);
      try {
        const upstream = await fetchImpl(target.toString(), {
          method: "GET",
          headers: baseHeaders,
          signal: AbortSignal.timeout(10_000),
        });
        const text = await upstream.text();
        let body: unknown;
        try {
          body = JSON.parse(text) as unknown;
        } catch (error) {
          request.payload.logger.warn(
            {
              err: normalizeError(error),
              eventType: "payload.agents.upstream_invalid_json",
              agentKey: agentKey(request),
              path: target.pathname,
              upstreamStatus: upstream.status,
            },
            "Lantern agent read returned a non-JSON response",
          );
          body = { error: "upstream returned non-JSON" };
        }
        return Response.json(body, { status: upstream.status });
      } catch (error) {
        request.payload.logger.warn(
          {
            err: normalizeError(error),
            eventType: "payload.agents.upstream_unavailable",
            agentKey: agentKey(request),
            path: target.pathname,
          },
          "Lantern agent read failed",
        );
        return Response.json(
          { error: "upstream unavailable" },
          { status: 502 },
        );
      }
    };
  }

  function makeSSEHandler(buildPath: (key: string) => string): PayloadHandler {
    return async (request) => {
      const denial = guard(request);
      if (denial) return denial;

      const target = new URL(buildPath(agentKey(request)), options.lanternUrl);
      try {
        const upstream = await fetchImpl(target.toString(), {
          method: "GET",
          headers: { ...baseHeaders, accept: "text/event-stream" },
        });
        return new Response(upstream.body, {
          status: upstream.status,
          headers: {
            "content-type":
              upstream.headers.get("content-type") ?? "text/event-stream",
            "cache-control": "no-cache",
            "x-accel-buffering": "no",
          },
        });
      } catch (error) {
        request.payload.logger.warn(
          {
            err: normalizeError(error),
            eventType: "payload.agents.logs_stream_unavailable",
            agentKey: agentKey(request),
            path: target.pathname,
          },
          "Lantern agent log stream failed",
        );
        return Response.json(
          { error: "upstream unavailable" },
          { status: 502 },
        );
      }
    };
  }

  return [
    {
      path: "/lantern/agents",
      method: "get",
      handler: makeGetHandler(() => "/internal/payload/agents"),
    },
    {
      path: "/lantern/agents/:key",
      method: "get",
      handler: makeGetHandler((key) => `/internal/payload/agents/${key}`),
    },
    {
      path: "/lantern/agents/:key/runtime/status",
      method: "get",
      handler: makeGetHandler(
        (key) => `/internal/payload/agents/${key}/runtime/status`,
      ),
    },
    {
      path: "/lantern/agents/:key/runtime/logs",
      method: "get",
      handler: makeSSEHandler(
        (key) => `/internal/payload/agents/${key}/runtime/logs`,
      ),
    },
    {
      path: "/lantern/agents/:key/sessions",
      method: "get",
      handler: makeGetHandler(
        (key) => `/internal/payload/agents/${key}/sessions`,
      ),
    },
  ];
}
