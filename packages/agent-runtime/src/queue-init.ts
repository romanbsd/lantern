import { materializeSecretEnvironment } from "@lantern/config";
import { createLogger, normalizeError } from "@lantern/observability";
import { PgBossAgentTransport } from "./pg-boss-transport.js";

const logger = createLogger({ service: "lantern-queue-init", level: "info" });

try {
  const environment = materializeSecretEnvironment(process.env, [
    { name: "DATABASE_URL" },
  ]);
  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL resolution failed");
  const transport = PgBossAgentTransport.fromConnectionString(
    databaseUrl,
    logger,
    { migrate: true, supervise: false },
  );
  await transport.start();
  await transport.stop();
  logger.info(
    { eventType: "queue.initialized" },
    "pg-boss schema and queues initialized",
  );
} catch (error) {
  logger.fatal(
    { err: normalizeError(error), eventType: "queue.initialization_failed" },
    "Failed to initialize pg-boss",
  );
  process.exitCode = 1;
}
