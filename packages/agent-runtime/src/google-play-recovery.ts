import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  createDatabaseClient,
  PostgresExternalActionStore,
  PostgresAuditStore,
} from "@lantern/db";
import {
  createLogger,
  createAuditRecorder,
  normalizeError,
  type AuditRecorder,
} from "@lantern/observability";

/** Local operator utility: authorization only; does not release kills or call Google. */
export async function authorizeGooglePlayRecovery(
  dependencies: {
    actions: Pick<PostgresExternalActionStore, "authorizeGooglePlayRecovery">;
    audit: AuditRecorder;
  },
  args: readonly string[],
) {
  const { values } = parseArgs({
    args: [...args],
    options: {
      "application-id": { type: "string" },
      "action-id": { type: "string" },
      "request-sha256": { type: "string" },
      "expected-attempt": { type: "string" },
      "request-id": { type: "string" },
      actor: { type: "string" },
      "confirm-recovery": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (
    !values["confirm-recovery"] ||
    !values["application-id"] ||
    !values["action-id"] ||
    !values["request-sha256"] ||
    !values["request-id"] ||
    !values.actor ||
    !values["expected-attempt"]
  )
    throw new Error(
      "Recovery requires explicit confirmation, application/action IDs, approved request digest, observed attempt, unique request ID and human actor",
    );
  const action = await dependencies.actions.authorizeGooglePlayRecovery({
    applicationId: values["application-id"],
    actionId: values["action-id"],
    expectedRequestSha256: values["request-sha256"],
    expectedAttempt: Number(values["expected-attempt"]),
    requestId: values["request-id"],
    actor: { kind: "human", id: values.actor },
  });
  await dependencies.audit({
    eventType: "external_action.recovery_authorized",
    level: "warn",
    message:
      "Human authorized Google Play recovery; historical attempt remains unknown and capability stays held",
    companyId: action.companyId,
    applicationId: action.applicationId,
    actor: { kind: "human", id: values.actor },
    requestId: values["request-id"],
    metadata: {
      actionId: action.id,
      requestSha256: action.requestSha256,
      previousOutcome: "unknown",
    },
  });
  return action;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const logger = createLogger({ service: "google-play-recovery" });
  let database: ReturnType<typeof createDatabaseClient> | undefined;
  try {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
    database = createDatabaseClient(process.env.DATABASE_URL);
    const audit = createAuditRecorder({
      audit: new PostgresAuditStore(database.sql),
      logger,
      service: "google-play-recovery",
    });
    await authorizeGooglePlayRecovery(
      { actions: new PostgresExternalActionStore(database.sql), audit },
      process.argv.slice(2),
    );
  } catch (error) {
    logger.error(
      {
        eventType: "external_action.recovery_refused",
        err: normalizeError(error),
      },
      "Google Play recovery authorization failed",
    );
    process.exitCode = 1;
  } finally {
    await database?.close();
  }
}
