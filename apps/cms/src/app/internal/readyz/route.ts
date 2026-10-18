import { createLogger, parseLogLevel } from "@lantern/observability";
import { getPayload } from "payload";
import config from "../../../../payload.config";
import { handleOperatorReadiness } from "../../../operator-readiness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const logger = createLogger({
  service: "lantern-cms",
  level: parseLogLevel(process.env.LANTERN_LOG_LEVEL),
});

type QueryablePool = {
  query: (queryConfig: {
    text: string;
    query_timeout: number;
  }) => Promise<unknown>;
};

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("schema_unavailable"));
    }, timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(
          error instanceof Error
            ? error
            : new Error("schema_unavailable", { cause: error }),
        );
      },
    );
  });
}

export async function GET(): Promise<Response> {
  return handleOperatorReadiness({
    query: (text, timeoutMs) =>
      withTimeout(
        (async () => {
          const payload = await getPayload({ config });
          const pool = payload.db.pool as QueryablePool | undefined;
          if (!pool) throw new Error("schema_unavailable");
          await pool.query({ text, query_timeout: timeoutMs });
        })(),
        timeoutMs,
      ),
    log: (fields, message) => {
      logger.warn(fields, message);
    },
  });
}
