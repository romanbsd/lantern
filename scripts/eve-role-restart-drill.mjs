#!/usr/bin/env node
// Owned deterministic host proof; never a production fleet command.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { ClientError } from "eve/client";
import { databaseUrlForTests } from "../test-support/database-url.ts";
import { createLogger } from "../packages/observability/dist/index.js";
import {
  loadWorkflowIsolationSql,
  prepareEveWorkflow,
} from "./prepare-eve-workflow.mjs";
import { finalizeDrill, runRestartDrill } from "./eve-restart-drill.mjs";

const roles = ["director", "researcher"];
const logger = createLogger({ service: "eve-role-restart-drill" });

export function createRoleCheckpointBarrier() {
  const entries = new Map();
  let release, refuse;
  const gate = new Promise((resolve, reject) => {
    release = resolve;
    refuse = reject;
  });
  // Both callers consume this outcome; retain failure without an unhandled rejection.
  void gate.catch(() => undefined);
  return async (entry) => {
    if (
      !roles.includes(entry.roleKey) ||
      entries.has(entry.roleKey) ||
      !entry.sessionId ||
      !entry.applicationId
    )
      throw new Error("Invalid or duplicate role checkpoint");
    entries.set(entry.roleKey, entry);
    if (entries.size === roles.length) {
      try {
        const pair = roles.map((role) => entries.get(role));
        if (
          pair[0].sessionId === pair[1].sessionId ||
          pair[0].applicationId === pair[1].applicationId
        )
          throw new Error("Role checkpoints must have independent identities");
        await Promise.all(
          pair.map(async (own, index) => {
            const foreign = pair[1 - index];
            const visible = await own.client.sessions
              .attach(own.sessionId)
              .snapshot({ signal: AbortSignal.timeout(5_000) });
            if (
              !visible.events?.some(
                (event) => event.type === "message.received",
              )
            )
              throw new Error("Own session trace was not established");
            try {
              const hidden = await own.client.sessions
                .attach(foreign.sessionId)
                .snapshot({ signal: AbortSignal.timeout(5_000) });
              // Eve synthesizes the requested identity locally and returns an
              // empty finite stream for invisible sessions. That is not data.
              if (Array.isArray(hidden.events) && hidden.events.length === 0)
                return;
            } catch (error) {
              if (error instanceof ClientError && error.status === 404) return;
              throw new Error("Foreign-session refusal was not established");
            }
            throw new Error("Foreign session was readable");
          }),
        );
        release();
      } catch (error) {
        refuse(error);
      }
    }
    await gate;
  };
}

export function assertRolePairEvidence(reports) {
  if (reports.length !== 2) throw new Error("Both role reports required");
  for (const role of roles) {
    const report = reports.find((item) => item.roleKey === role);
    if (
      !report ||
      typeof report.sessionId !== "string" ||
      !report.sessionId ||
      typeof report.applicationId !== "string" ||
      !report.applicationId ||
      report.status !== "passed" ||
      !report.authenticationChecked ||
      report.worldMode !== "role-postgres" ||
      report.effectCount !== 1 ||
      report.persistentRun?.id !== report.sessionId ||
      report.persistentRun?.roleKey !== role ||
      report.mode !== (role === "director" ? "restart" : "control") ||
      (role === "director" && report.restartStopOutcome !== "terminated")
    )
      throw new Error("Incomplete role restart evidence");
  }
  if (
    reports[0].sessionId === reports[1].sessionId ||
    reports[0].applicationId === reports[1].applicationId
  )
    throw new Error("Role reports must have independent identities");
}

export function summarizeRoleOutcomes(outcomes) {
  const reports = outcomes
    .filter((item) => item.status === "fulfilled")
    .map((item) => item.value);
  if (
    reports.some(
      (report) =>
        !Number.isInteger(report.effectCount) || report.effectCount < 0,
    )
  )
    throw new Error("Invalid child effect count");
  const verifiedEffectCount = reports.reduce(
    (sum, report) => sum + report.effectCount,
    0,
  );
  const effectCountComplete =
    outcomes.length === roles.length && reports.length === roles.length;
  return {
    roles: reports,
    verifiedEffectCount,
    effectCountComplete,
    effectCount: effectCountComplete ? verifiedEffectCount : null,
  };
}

export async function runRoleRestartDrill() {
  const url = databaseUrlForTests({
    ...process.env,
    LANTERN_INTEGRATION_TESTS: "1",
  });
  await loadWorkflowIsolationSql(); // Refuse an unbuilt workspace before creating database state.
  const suffix = randomBytes(8).toString("hex");
  const database = `lantern_role_test_${suffix}`;
  const user = `lantern_role_${suffix}`;
  const directory = await mkdtemp(join(tmpdir(), "lantern-eve-role-restart-"));
  const admin = postgres(url, { max: 1, prepare: false });
  const target = new URL(url);
  target.pathname = `/${database}`;
  target.username = user;
  target.password = randomUUID();
  let stage = "create_role";
  let userCreated = false,
    databaseCreated = false,
    failure;
  const report = {
    schemaVersion: 1,
    eventType: "eve.role_restart_drill.completed",
    actor: "fixture",
    claimLevel: "authenticated-local-process-exercised",
    w02Closed: false,
    directory,
    status: "failed",
    roles: [],
    effectCount: null,
    verifiedEffectCount: 0,
    effectCountComplete: false,
  };
  try {
    // Identifiers and password are generated locally, never supplied by callers.
    await admin.unsafe(
      `CREATE ROLE "${user}" LOGIN PASSWORD '${target.password}' NOSUPERUSER NOBYPASSRLS`,
    );
    userCreated = true;
    stage = "grant_owned_role";
    // The fixture administrator may be CREATEDB/CREATEROLE, not superuser.
    // Membership is only in this new owned role, never an existing subsystem.
    const [administrator] = await admin`select current_user as name`;
    if (typeof administrator?.name !== "string" || !administrator.name)
      throw new Error("Fixture administrator identity unavailable");
    // PostgreSQL already grants creator administration. Grant only the owned
    // role's SET/inherited ownership, not ADMIN back to its own grantor.
    await admin`GRANT ${admin(user)} TO ${admin(administrator.name)} WITH INHERIT TRUE, SET TRUE`;
    stage = "create_database";
    await admin.unsafe(`CREATE DATABASE "${database}" OWNER "${user}"`);
    databaseCreated = true;
    stage = "prepare_world";
    await prepareEveWorkflow(target.toString(), { roleIsolation: true });
    logger.info(
      { eventType: "eve.role_restart_drill.started", actor: "fixture", roles },
      "Starting isolated role restart pair",
    );
    const onCheckpoint = createRoleCheckpointBarrier();
    stage = "host_pair";
    const outcomes = await Promise.allSettled(
      roles.map((roleKey) =>
        runRestartDrill(
          roleKey === "director" ? "restart" : "control",
          "role-postgres",
          { roleKey, databaseUrl: target.toString(), onCheckpoint },
        ),
      ),
    );
    Object.assign(report, summarizeRoleOutcomes(outcomes));
    if (outcomes.some((item) => item.status === "rejected"))
      throw new Error("Role host drill failed; inspect retained child reports");
    assertRolePairEvidence(report.roles);
    report.foreignDataHidden = true;
    report.status = "passed";
  } catch (error) {
    failure = error;
    report.errorCode = "ROLE_DRILL_FAILED";
    report.failureStage = stage;
    report.causeCode =
      typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code)
        ? error.code
        : "UNEXPECTED_ERROR";
    report.error = "Role host drill failed; inspect retained child reports";
    logger.error(
      {
        eventType: "eve.role_restart_drill.failed",
        actor: "fixture",
        errorCode: report.errorCode,
        failureStage: report.failureStage,
        causeCode: report.causeCode,
      },
      "Role restart drill failed; inspect retained fixture evidence",
    );
  } finally {
    await finalizeDrill({
      directory,
      report,
      collectEffects: false,
      stopHost: async () => {
        try {
          if (databaseCreated)
            await admin.unsafe(`DROP DATABASE "${database}"`);
          if (userCreated) await admin.unsafe(`DROP ROLE "${user}"`);
        } finally {
          await admin.end({ timeout: 5 });
        }
      },
      closeLog: async () => undefined,
    });
  }
  if (failure)
    throw new Error("Role restart drill failed; inspect retained report");
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.length !== 2) {
    process.stderr.write("Usage: node scripts/eve-role-restart-drill.mjs\n");
    process.exitCode = 64;
  } else
    runRoleRestartDrill().catch((error) => {
      logger.error(
        {
          eventType: "eve.role_restart_drill.exit_failed",
          actor: "fixture",
          errorCode: error.code ?? error.name,
        },
        "Role drill exited without acceptance",
      );
      process.exitCode = 1;
    });
}
