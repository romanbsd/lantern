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
const EXPECTED_WORKFLOW_VERSION = "5.0.3";
const BOOTSTRAP_TIMEOUT_MS = 60_000;
const LOCK_WAIT_MS = BOOTSTRAP_TIMEOUT_MS + 10_000;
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

/** @param {() => Promise<{ WORKFLOW_ROLE_ISOLATION_SQL?: unknown }>} importModule */
export async function loadWorkflowIsolationSql(
  importModule = () => import("../packages/eve-world/dist/index.js"),
) {
  try {
    const { WORKFLOW_ROLE_ISOLATION_SQL: sql } = await importModule();
    if (typeof sql !== "string" || !sql.trim())
      throw new Error("Invalid export");
    return sql;
  } catch {
    // Import failures may contain paths or connection details; never expose them.
    throw new PreparationError(
      "WORKFLOW_ISOLATION_UNAVAILABLE",
      "Build the Eve world package before role isolation preparation",
    );
  }
}

// Fail before any database connection if an install lost the ownership patch.
export async function assertPatchedWorkflowPackage(packageDirectory) {
  let manifest;
  try {
    manifest = JSON.parse(
      await readFile(join(packageDirectory, "package.json"), "utf8"),
    );
  } catch {
    throw new PreparationError(
      "WORKFLOW_INSTALLATION_INVALID",
      "PostgreSQL Workflow installation is incomplete or malformed",
    );
  }
  if (manifest?.version !== EXPECTED_WORKFLOW_VERSION)
    throw new PreparationError(
      "WORKFLOW_VERSION_UNVERIFIED",
      "Unverified PostgreSQL Workflow package version",
    );
  for (const [path, expected] of Object.entries(fingerprints)) {
    let content;
    try {
      content = await readFile(join(packageDirectory, path));
    } catch {
      throw new PreparationError(
        "WORKFLOW_PATCH_MISSING",
        "PostgreSQL Workflow queue ownership patch is missing",
      );
    }
    const actual = createHash("sha256").update(content).digest("hex");
    if (actual !== expected)
      throw new PreparationError(
        "WORKFLOW_PATCH_MISSING",
        "PostgreSQL Workflow queue ownership patch is missing",
      );
  }
}

export async function prepareEveWorkflow(
  databaseUrl,
  { roleIsolation = false } = {},
) {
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
  const { createLogger } =
    await import("../packages/observability/dist/index.js");
  const noticeLogger = createLogger({ service: "eve-workflow-bootstrap" });
  const sql = postgres(databaseUrl, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    onnotice: (notice) =>
      noticeLogger.info(
        {
          eventType: "eve.workflow.database_notice",
          actor: "operator",
          code: /^[A-Z0-9]{5}$/.test(notice.code ?? "")
            ? notice.code
            : "PG_NOTICE",
        },
        "Workflow database notice",
      ),
  });
  try {
    await sql.begin(async (transaction) => {
      await transaction`select set_config('lock_timeout', ${`${LOCK_WAIT_MS}ms`}, true)`;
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
            timeout: BOOTSTRAP_TIMEOUT_MS,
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
      if (roleIsolation) {
        const isolationSql = await loadWorkflowIsolationSql();
        try {
          await transaction.unsafe(isolationSql);
        } catch (error) {
          if (error?.code === "P0001")
            throw new PreparationError(
              "WORKFLOW_ISOLATION_REFUSED",
              "Workflow role isolation refused; inspect existing state, policies and isolation version",
            );
          throw new PreparationError(
            "WORKFLOW_ISOLATION_FAILED",
            "Workflow role isolation failed; inspect database permissions and schema",
          );
        }
      }
    });
    return {
      version: EXPECTED_WORKFLOW_VERSION,
      legacyQueueAdoption: false,
      roleIsolation,
    };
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
    if (
      process.argv.slice(2).some((argument) => argument !== "--role-isolation")
    )
      throw new PreparationError(
        "ARGUMENT_INVALID",
        "Only --role-isolation is supported",
      );
    const result = await prepareEveWorkflow(process.env.DATABASE_URL, {
      roleIsolation: process.argv.includes("--role-isolation"),
    });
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
