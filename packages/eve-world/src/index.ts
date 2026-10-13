import { MARKETING_EVE_FLEET_ROLES } from "@lantern/contracts";
import { createLogger, normalizeError } from "@lantern/observability";
import { createWorld as createPostgresWorld } from "@workflow/world-postgres";
import { getQueueTopicPrefix, resolveQueueNamespace } from "@workflow/world";
import { Pool } from "pg";
import { WORKFLOW_POLICY_MANIFEST_QUERY } from "./isolation.js";
export { WORKFLOW_ROLE_ISOLATION_SQL } from "./isolation.js";

export class WorkflowIsolationError extends Error {}
const logger = createLogger({ service: "eve-world" });
// Preserve bounded diagnostic codes, never provider messages or connection data.
function failureCode(error: unknown, fallback: string): string {
  for (let depth = 0; depth < 3 && error instanceof Error; depth++) {
    if (
      "code" in error &&
      typeof error.code === "string" &&
      /^[A-Z0-9_]{1,32}$/.test(error.code)
    )
      return error.code;
    error = error.cause;
  }
  return fallback;
}
export async function createWorld(
  configuration: {
    roleKey?: string;
    databaseUrl?: string;
    pool?: Pool;
  } = {},
): Promise<ReturnType<typeof createPostgresWorld>> {
  const roleKey = configuration.roleKey ?? process.env.LANTERN_EVE_ROLE;
  if (
    typeof roleKey !== "string" ||
    !MARKETING_EVE_FLEET_ROLES.some((key) => key === roleKey)
  )
    throw new WorkflowIsolationError("An explicit known Eve role is required");
  const options = `-c lantern.workflow_role=${roleKey}`;
  const databaseUrl = configuration.databaseUrl ?? process.env.DATABASE_URL;
  if (!configuration.pool) {
    let parsed: URL;
    try {
      parsed = new URL(databaseUrl ?? "");
    } catch {
      throw new WorkflowIsolationError(
        "An explicit PostgreSQL DATABASE_URL is required",
      );
    }
    if (
      !["postgres:", "postgresql:"].includes(parsed.protocol) ||
      !parsed.hostname ||
      parsed.pathname.length < 2
    )
      throw new WorkflowIsolationError(
        "An explicit PostgreSQL DATABASE_URL is required",
      );
  } else if (configuration.pool.options.options !== options) {
    throw new WorkflowIsolationError(
      "Caller pool must have immutable matching role options",
    );
  }
  const pool =
    configuration.pool ??
    new Pool({
      connectionString: databaseUrl,
      options,
      max: 8,
      connectionTimeoutMillis: 5_000,
    });
  try {
    const {
      rows: [identity],
    } = await pool.query<{ unsafe: boolean; role: string }>(
      `SELECT rolsuper OR rolbypassrls AS unsafe, current_setting('lantern.workflow_role', true) AS role
       FROM pg_roles WHERE rolname = current_user`,
    );
    if (identity?.unsafe !== false || identity.role !== roleKey)
      throw new WorkflowIsolationError(
        "Runtime credentials or role context bypass isolation",
      );
    const {
      rows: [installed],
    } = await pool.query<{ version: number; matches: boolean }>(
      `SELECT version, lantern_role_isolation.manifest = current.manifest AS matches FROM workflow.lantern_role_isolation,
       (${WORKFLOW_POLICY_MANIFEST_QUERY}) current WHERE id = 1`,
    );
    if (installed?.version !== 1 || !installed.matches)
      throw new WorkflowIsolationError(
        "Workflow role policy is absent or changed",
      );
    const namespace = resolveQueueNamespace();
    const queuePrefix = getQueueTopicPrefix("workflow", namespace);
    const world = createPostgresWorld({
      pool,
      ...(namespace !== undefined ? { namespace } : {}),
      jobPrefix: `lantern_eve_${roleKey}_`,
      queueConcurrency: 2,
      applicationManagedShutdown: true,
    });
    // Upstream reenqueueActiveRuns catches per-run queue failures. Startup must
    // instead fail closed, while the underlying queue still initializes itself.
    let starting: Promise<void> | undefined;
    let closing: Promise<void> | undefined;
    world.start = () => {
      if (closing) {
        logger.warn(
          {
            eventType: "eve.world.start_refused",
            actor: "eve-world",
            roleKey,
            errorCode: "WORLD_CLOSING",
          },
          "World is closing or closed",
        );
        return Promise.reject(
          new WorkflowIsolationError("World is closing or closed"),
        );
      }
      return (starting ??= (async () => {
        let cursor: string | undefined;
        let count = 0;
        try {
          for (;;) {
            const page = await world.runs.list({
              status: ["pending", "running"],
              resolveData: "none",
              pagination: { ...(cursor ? { cursor } : {}), limit: 100 },
            });
            for (const run of page.data) {
              await world.queue(
                `${queuePrefix}${run.workflowName}`,
                { runId: run.runId },
                { idempotencyKey: `lantern-recover:${roleKey}:${run.runId}` },
              );
              count++;
            }
            if (!page.hasMore) break;
            if (!page.cursor || page.cursor === cursor)
              throw new WorkflowIsolationError(
                "Recovery pagination did not advance",
              );
            cursor = page.cursor;
          }
          logger.info(
            {
              eventType: "eve.world.recovered",
              actor: "eve-world",
              roleKey,
              count,
            },
            "Role recovery enqueued",
          );
        } catch (error) {
          logger.error(
            {
              eventType: "eve.world.recovery_failed",
              actor: "eve-world",
              roleKey,
              count,
              err: normalizeError(
                new WorkflowIsolationError("Role recovery refused"),
              ),
              errorCode: failureCode(error, "WORLD_RECOVERY_REFUSED"),
            },
            "Role recovery refused",
          );
          throw new WorkflowIsolationError("Role recovery refused");
        }
      })());
    };
    if (!world.close)
      throw new WorkflowIsolationError("World closure is unavailable");
    const closeWorld = world.close.bind(world);
    world.close = () =>
      (closing ??= (async () => {
        try {
          // A failed recovery already emitted its safe diagnostic. Drain its
          // settled outcome before closing queue resources and the owned pool.
          await starting?.catch(() => undefined);
          await closeWorld();
        } finally {
          if (!configuration.pool) await pool.end();
        }
      })());
    logger.info(
      { eventType: "eve.world.ready", actor: "eve-world", roleKey },
      "Role-isolated PostgreSQL world ready",
    );
    return world;
  } catch (error) {
    logger.error(
      {
        eventType: "eve.world.refused",
        actor: "eve-world",
        roleKey,
        err: normalizeError(
          error instanceof WorkflowIsolationError
            ? error
            : new WorkflowIsolationError(
                "Persistent world initialization refused",
              ),
        ),
        errorCode: failureCode(error, "WORLD_ISOLATION_REFUSED"),
      },
      "Persistent world initialization refused",
    );
    if (!configuration.pool) await pool.end();
    throw new WorkflowIsolationError("Persistent world initialization refused");
  }
}
