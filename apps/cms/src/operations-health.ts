export type OperationsProbe = {
  key: "server" | "worker";
  status: "ready" | "unavailable";
  reason: "ok" | "http_failure" | "invalid_response" | "unreachable";
  queueDepth: number | null;
};

/** Local infrastructure reads only. Never accepts a request-supplied target. */
export async function readOperationsHealth(options: {
  host?: string;
  fetchImpl?: typeof fetch;
  warn: (fields: {
    eventType: string;
    component: string;
    errorCode: string;
  }) => void;
}): Promise<OperationsProbe[]> {
  const host = options.host ?? "127.0.0.1";
  if (host !== "runwisp" && host !== "127.0.0.1") {
    throw new Error("Unsupported operations health host");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  return Promise.all(
    (["server", "worker"] as const).map(
      async (key): Promise<OperationsProbe> => {
        const fail = (
          reason: Exclude<OperationsProbe["reason"], "ok">,
        ): OperationsProbe => {
          options.warn({
            eventType: "operations.probe_failed",
            component: key,
            errorCode: reason,
          });
          return { key, status: "unavailable", reason, queueDepth: null };
        };
        try {
          const response = await fetchImpl(
            `http://${host}:${key === "server" ? "3210" : "3212"}/healthz`,
            {
              cache: "no-store",
              redirect: "error",
              signal: AbortSignal.timeout(3_000),
            },
          );
          if (!response.ok) return fail("http_failure");
          const body: unknown = await response.json();
          if (
            typeof body !== "object" ||
            body === null ||
            !("status" in body) ||
            body.status !== "ok"
          ) {
            return fail("invalid_response");
          }
          const depth: unknown =
            "queueDepth" in body ? body.queueDepth : undefined;
          if (
            key === "worker" &&
            (typeof depth !== "number" ||
              !Number.isSafeInteger(depth) ||
              depth < 0)
          ) {
            return fail("invalid_response");
          }
          return {
            key,
            status: "ready",
            reason: "ok",
            queueDepth:
              key === "worker" && typeof depth === "number" ? depth : null,
          };
        } catch {
          // Fixed reason codes only: fetch errors may contain credentials/URLs.
          return fail("unreachable");
        }
      },
    ),
  );
}
