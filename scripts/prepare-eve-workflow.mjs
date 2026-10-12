#!/usr/bin/env node

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";

const execFileAsync = promisify(execFile);
class PreparationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const require = createRequire(
  new URL("../apps/eve-marketing-team/package.json", import.meta.url),
);
const fingerprints = {
  "dist/queue.js":
    "ea17e732371d2fcbbe64df5c634166798cdd993b2a31b02d1e9298f582f0c6f1",
  "src/drizzle/migrations/0008_migrate_pgboss_to_graphile.sql":
    "7da1117d95a01052882f3f33bf9dfc768cbc469db4e701ae5c3bc3bb81ece450",
};

// Fail before any database connection if an install lost the ownership patch.
export async function assertPatchedWorkflowPackage(packageDirectory) {
  const manifest = JSON.parse(
    await readFile(join(packageDirectory, "package.json"), "utf8"),
  );
  if (manifest.version !== "5.0.3")
    throw new PreparationError(
      "WORKFLOW_VERSION_UNVERIFIED",
      "Unverified PostgreSQL Workflow package version",
    );
  for (const [path, expected] of Object.entries(fingerprints)) {
    const actual = createHash("sha256")
      .update(await readFile(join(packageDirectory, path)))
      .digest("hex");
    if (actual !== expected)
      throw new PreparationError(
        "WORKFLOW_PATCH_MISSING",
        "PostgreSQL Workflow queue ownership patch is missing",
      );
  }
}

export async function prepareEveWorkflow(databaseUrl) {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new PreparationError(
      "DATABASE_URL_INVALID",
      "An explicit PostgreSQL DATABASE_URL is required",
    );
  }
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new PreparationError(
      "DATABASE_URL_INVALID",
      "An explicit PostgreSQL DATABASE_URL is required",
    );

  const packageDirectory = dirname(
    dirname(require.resolve("@workflow/world-postgres")),
  );
  await assertPatchedWorkflowPackage(packageDirectory);
  const sql = postgres(databaseUrl, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
  });
  try {
    await sql.begin(async (transaction) => {
      await transaction`set local lock_timeout = '15s'`;
      await transaction`select pg_advisory_xact_lock(hashtextextended('lantern.eve.workflow.bootstrap', 0))`;
      const directory = await mkdtemp(
        join(tmpdir(), "lantern-workflow-setup-"),
      );
      try {
        // Empty cwd and a minimal environment prevent dotenv/default-URL fallback
        // and prevent caller WORKFLOW_POSTGRES_URL from targeting a second DB.
        await execFileAsync(
          process.execPath,
          [join(packageDirectory, "bin/setup.js")],
          {
            cwd: directory,
            env: { PATH: process.env.PATH, DATABASE_URL: databaseUrl },
            timeout: 60_000,
            maxBuffer: 256 * 1024,
          },
        );
      } catch {
        // Child output may include connection details. Keep it out of errors/logs.
        throw new PreparationError(
          "WORKFLOW_BOOTSTRAP_FAILED",
          "PostgreSQL Workflow bootstrap failed",
        );
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    return { version: "5.0.3", legacyQueueAdoption: false };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { createLogger, normalizeError } =
    await import("../packages/observability/dist/index.js");
  const logger = createLogger({ service: "eve-workflow-bootstrap" });
  try {
    const result = await prepareEveWorkflow(process.env.DATABASE_URL);
    logger.info(
      { eventType: "eve.workflow.prepared", actor: "operator", ...result },
      "Prepared PostgreSQL Workflow storage; fleet selection unchanged",
    );
  } catch (error) {
    logger.error(
      {
        eventType: "eve.workflow.prepare_failed",
        actor: "operator",
        err: normalizeError(
          error instanceof PreparationError
            ? error
            : new Error("Workflow preparation failed"),
        ),
        errorCode:
          typeof error?.code === "string" &&
          /^[A-Z0-9_]{1,32}$/.test(error.code)
            ? error.code
            : "WORKFLOW_PREPARATION_FAILED",
      },
      "Workflow preparation failed; check database access and pinned installation",
    );
    process.exitCode = 1;
  }
}
