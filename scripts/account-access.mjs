import { parseArgs } from "node:util";
import { createDatabaseClient } from "../packages/db/dist/client.js";
import { PostgresAccountAccessStore } from "../packages/db/dist/account-access-store.js";
import { materializeSecretEnvironment } from "../packages/config/dist/index.js";
import {
  createLogger,
  normalizeError,
} from "../packages/observability/dist/index.js";
import { AccountAccessService } from "../packages/server/dist/account-access-service.js";

function parse(argv) {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { "user-id": { type: "string" }, reason: { type: "string" } },
  });
  if (
    parsed.positionals.length !== 1 ||
    !["grant", "revoke"].includes(parsed.positionals[0])
  ) {
    throw new Error(
      "Usage: node --env-file=.env scripts/account-access.mjs grant|revoke --user-id <opaque-auth-id> --reason <machine_reason_code>",
    );
  }
  if (!parsed.values["user-id"] || !parsed.values.reason)
    throw new Error("User id and reason are required");
  return {
    grant: parsed.positionals[0] === "grant",
    userId: parsed.values["user-id"],
    reason: parsed.values.reason,
  };
}

let database;
const logger = createLogger({ service: "account-access-cli" });
try {
  const input = parse(process.argv.slice(2));
  const environment = materializeSecretEnvironment(process.env, [
    { name: "DATABASE_URL" },
  ]);
  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  database = createDatabaseClient(databaseUrl);
  const service = new AccountAccessService(
    new PostgresAccountAccessStore(database.sql),
    logger,
  );
  await service.setPlatformOperatorGrant(input);
} catch (error) {
  logger.error(
    { eventType: "account.access_cli_failed", err: normalizeError(error) },
    "Account access command failed",
  );
  process.exitCode = 1;
} finally {
  if (database) {
    try {
      await database.close();
    } catch (error) {
      logger.error(
        {
          eventType: "account.access_cli_database_close_failed",
          err: normalizeError(error),
        },
        "Account access database close failed",
      );
      process.exitCode = 1;
    }
  }
}
