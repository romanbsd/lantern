import { parseArgs } from "node:util";
import { createDatabaseClient } from "../packages/db/dist/client.js";
import { PostgresWorkspaceSpendingStore } from "../packages/db/dist/workspace-spending-store.js";
import { materializeSecretEnvironment } from "../packages/config/dist/index.js";
import {
  createLogger,
  normalizeError,
} from "../packages/observability/dist/index.js";
import { WorkspaceSpendingService } from "../packages/server/dist/workspace-spending-service.js";

const logger = createLogger({ service: "workspace-spending-cli" });
let database;
try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "company-id": { type: "string" },
      "monthly-limit-micros": { type: "string" },
      active: { type: "string" },
      reason: { type: "string" },
    },
  });
  const command = positionals[0];
  if (
    positionals.length !== 1 ||
    !["status", "set"].includes(command) ||
    !values["company-id"]
  )
    throw new Error(
      "Usage: workspace-spending.mjs status|set --company-id UUID [--monthly-limit-micros INTEGER --active true|false --reason MACHINE_CODE]",
    );
  if (
    command === "set" &&
    (!values["monthly-limit-micros"] ||
      !["true", "false"].includes(values.active) ||
      !values.reason)
  )
    throw new Error(
      "Setting spending controls requires a limit, explicit active true|false, and reason",
    );
  const env = materializeSecretEnvironment(process.env, [
    { name: "DATABASE_URL" },
  ]);
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  database = createDatabaseClient(env.DATABASE_URL);
  const service = new WorkspaceSpendingService(
    new PostgresWorkspaceSpendingStore(database.sql),
    logger,
  );
  const status =
    command === "status"
      ? await service.getStatus(values["company-id"])
      : await service.setControl(
          {
            companyId: values["company-id"],
            monthlyLimitMicros: values["monthly-limit-micros"],
            active: values.active === "true",
            reason: values.reason,
          },
          "workspace-spending-cli",
        );
  logger.info(
    {
      eventType: "workspace.spending_cli_completed",
      companyId: values["company-id"],
      status,
    },
    "Workspace spending command completed",
  );
} catch (error) {
  logger.error(
    { eventType: "workspace.spending_cli_failed", err: normalizeError(error) },
    "Workspace spending command failed",
  );
  process.exitCode = 1;
} finally {
  if (database) {
    try {
      await database.close();
    } catch (error) {
      logger.error(
        {
          eventType: "workspace.spending_cli_close_failed",
          err: normalizeError(error),
        },
        "Workspace spending database close failed",
      );
      process.exitCode = 1;
    }
  }
}
