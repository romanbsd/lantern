import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createLogger, parseLogLevel } from "@lantern/observability";
import {
  operatorReturnHeader,
  safeOperatorReturnPath,
} from "./operator-return-path";

const logger = createLogger({
  service: "lantern-cms",
  level: parseLogLevel(process.env.LANTERN_LOG_LEVEL),
});

const fetchSiteValues = new Set([
  "cross-site",
  "same-origin",
  "same-site",
  "none",
]);
const requestIdPattern =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i;

function safeFetchSite(headers: Headers): string {
  const value = headers.get("sec-fetch-site");
  return value && fetchSiteValues.has(value) ? value : "unknown";
}

function safeRequestId(headers: Headers): string | undefined {
  const value = headers.get("x-request-id");
  return value && requestIdPattern.test(value) ? value : undefined;
}

export function operatorLoginPath(nextPath: string): string {
  return `/admin/login?redirect=${encodeURIComponent(safeOperatorReturnPath(nextPath) ?? "/")}&reason=sign-in-required`;
}

export async function requireOperatorUser(
  nextPath = "/",
): Promise<{ id: string }> {
  const [{ getPayload }, { default: config }] = await Promise.all([
    import("payload"),
    import("../payload.config"),
  ]);
  const requestHeaders = await headers();
  const payload = await getPayload({ config });
  const authentication = await payload.auth({ headers: requestHeaders });

  if (!authentication.user) {
    const requestId = safeRequestId(requestHeaders);
    logger.warn(
      {
        eventType: "cms.operator.authentication_denied",
        reason: "authentication_user_missing",
        hasCookie: requestHeaders.has("cookie"),
        hasOrigin: requestHeaders.has("origin"),
        fetchSite: safeFetchSite(requestHeaders),
        ...(requestId ? { requestId } : {}),
      },
      "Operator authentication denied",
    );
    redirect(
      operatorLoginPath(
        safeOperatorReturnPath(requestHeaders.get(operatorReturnHeader)) ??
          nextPath,
      ),
    );
  }

  return { id: String(authentication.user.id) };
}
