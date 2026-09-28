const connectionStringPattern = /postgres(?:ql)?:\/\/\S+/gi;
const credentialPattern = /[^\s/@:]+:(?:[^@\s]*@)+/g;

export const operatorSchemaQuery =
  'SELECT "id", "email", "hash", "salt" FROM "users" LIMIT 0';

const operatorReadinessTimeoutMs = 1_000;

type ReadinessLog = (
  fields: {
    eventType: "cms.readiness_failed";
    errorCode: "schema_unavailable";
    errorType: string;
    errorMessage: string;
  },
  message: string,
) => void;

export function sanitizeReadinessError(error: unknown): {
  type: string;
  message: string;
} {
  const type = error instanceof Error ? error.name : "Error";
  const raw = error instanceof Error ? error.message : "schema_unavailable";
  const message = raw
    .replace(connectionStringPattern, "[redacted]")
    .replace(credentialPattern, "[redacted]@")
    .replace(/password[=:]\S+/gi, "password=[redacted]");
  return {
    type,
    message: message.length > 0 ? message : "schema_unavailable",
  };
}

export async function handleOperatorReadiness(options: {
  query: (text: string, timeoutMs: number) => Promise<unknown>;
  log: ReadinessLog;
}): Promise<Response> {
  try {
    await options.query(operatorSchemaQuery, operatorReadinessTimeoutMs);
    return Response.json({ status: "ready" });
  } catch (error) {
    const sanitized = sanitizeReadinessError(error);
    options.log(
      {
        eventType: "cms.readiness_failed",
        errorCode: "schema_unavailable",
        errorType: sanitized.type,
        errorMessage: sanitized.message,
      },
      "CMS operator schema is not ready",
    );
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}
