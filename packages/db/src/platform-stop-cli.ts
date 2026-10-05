import { parseArgs } from "node:util";
import postgres from "postgres";
import { resolveSecret } from "@lantern/config";
import {
  createAuditRecorder,
  createLogger,
  normalizeError,
} from "@lantern/observability";
import { PostgresAuditStore } from "./audit-store.js";
import {
  PlatformEmergencyStopAuthorityError,
  PlatformEmergencyStopConflictError,
  PostgresPlatformEmergencyStopStore,
} from "./platform-emergency-stop-store.js";

const logger = createLogger({
  service: "platform-stop",
  destination: process.stderr,
});
const commandContext: Record<string, unknown> = { scope: "platform" };

async function main(): Promise<void> {
  const [operation, ...arguments_] = process.argv.slice(2);
  if (
    operation !== "status" &&
    operation !== "stop" &&
    operation !== "resume"
  ) {
    throw new Error(
      "Usage: platform-stop status|stop|resume [--actor ID --reason TEXT --request-id UUID]",
    );
  }
  const { values } = parseArgs({
    args: arguments_,
    options: {
      actor: { type: "string" },
      reason: { type: "string" },
      "request-id": { type: "string" },
    },
    strict: true,
  });
  Object.assign(commandContext, {
    operation,
    ...(values.actor ? { actor: { kind: "human", id: values.actor } } : {}),
    ...(values["request-id"] ? { requestId: values["request-id"] } : {}),
  });
  if (
    operation !== "status" &&
    (!values.actor || !values.reason || !values["request-id"])
  ) {
    throw new Error("stop/resume require --actor, --reason, and --request-id");
  }
  if (
    operation === "status" &&
    (values.actor || values.reason || values["request-id"])
  ) {
    throw new Error("status accepts no mutation options");
  }

  const databaseUrl = resolveSecret(process.env, {
    name: "DATABASE_URL",
  }).reveal();
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    const store = new PostgresPlatformEmergencyStopStore(sql);
    if (operation === "status") {
      process.stdout.write(`${JSON.stringify(await store.current())}\n`);
    } else {
      const actorId = values.actor;
      if (!actorId) throw new Error("stop/resume require --actor");
      const actor = { kind: "human", id: actorId } as const;
      const result = await store.set(
        {
          requestId: values["request-id"],
          stopped: operation === "stop",
          reason: values.reason,
        },
        actor,
      );
      const audit = createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger,
        service: "platform-stop",
      });
      await audit({
        eventType: "platform.emergency_stop_changed",
        level: "warn",
        message: "Operator changed platform emergency stop",
        actor,
        requestId: result.state.requestId,
        metadata: {
          scope: "platform",
          stopped: result.state.stopped,
          version: result.state.version,
          replayed: result.replayed,
        },
      });
      process.stdout.write(
        `${JSON.stringify({ ...result, current: await store.current() })}\n`,
      );
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

await main().catch((error: unknown) => {
  const level =
    error instanceof PlatformEmergencyStopAuthorityError ||
    error instanceof PlatformEmergencyStopConflictError
      ? "warn"
      : "error";
  logger[level](
    {
      ...commandContext,
      eventType: "platform.emergency_stop_command_failed",
      err: normalizeError(error),
    },
    "Platform emergency stop command failed",
  );
  process.exitCode = 1;
});
