import pino from "pino";
import { createDatabaseClient } from "@lantern/db";
import { createApp } from "./app.js";
import { createAuth } from "./auth.js";
import { loadConfig } from "./config.js";

const logger = pino();
const config = loadConfig();
const database = createDatabaseClient(config.databaseUrl);
const auth = createAuth(database.db, {
  secret: config.authSecret,
  baseUrl: config.publicUrl,
  trustedOrigins: config.trustedOrigins,
  signupEnabled: config.signupEnabled,
});
const app = createApp({
  database,
  auth,
  trustedOrigins: config.trustedOrigins,
});

const server = app.listen(config.port, config.host, () => {
  logger.info(
    { host: config.host, port: config.port },
    "Lantern server listening",
  );
});

function shutdown(signal: string): void {
  logger.info({ signal }, "Lantern server shutting down");
  server.close((error) => {
    void database
      .close()
      .then(() => {
        if (error) {
          logger.error({ error }, "Server shutdown failed");
          process.exitCode = 1;
        }
      })
      .catch((closeError: unknown) => {
        logger.error({ error: closeError }, "Database shutdown failed");
        process.exitCode = 1;
      });
  });
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

export { createApp } from "./app.js";
export { createAuth, resolveSession } from "./auth.js";
export { loadConfig } from "./config.js";
