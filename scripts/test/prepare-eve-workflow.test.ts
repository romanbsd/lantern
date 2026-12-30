import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertPatchedWorkflowPackage,
  loadWorkflowIsolationSql,
  prepareEveWorkflow,
} from "../prepare-eve-workflow.mjs";

describe("Workflow bootstrap refuses unverified targets", () => {
  it.each([undefined, null, 42, {}, "", " \n\t"])(
    "classifies an invalid isolation export as unavailable (%s)",
    async (value) => {
      await expect(
        loadWorkflowIsolationSql(async () => ({
          WORKFLOW_ROLE_ISOLATION_SQL: value,
        })),
      ).rejects.toMatchObject({ code: "WORKFLOW_ISOLATION_UNAVAILABLE" });
    },
  );
  it("refuses a missing export and sanitizes rejected imports", async () => {
    await expect(
      loadWorkflowIsolationSql(async () => ({})),
    ).rejects.toMatchObject({
      code: "WORKFLOW_ISOLATION_UNAVAILABLE",
    });
    const error = await loadWorkflowIsolationSql(async () => {
      throw new Error("private connection details");
    }).catch((error: unknown) => error);
    expect(error).toMatchObject({
      code: "WORKFLOW_ISOLATION_UNAVAILABLE",
      message: "Build the Eve world package before role isolation preparation",
    });
    expect(error).not.toHaveProperty("cause");
    expect(String(error)).not.toContain("private connection details");
  });
  it("preserves valid trusted isolation SQL", async () => {
    const sql = " SELECT 1;\n";
    await expect(
      loadWorkflowIsolationSql(async () => ({
        WORKFLOW_ROLE_ISOLATION_SQL: sql,
      })),
    ).resolves.toBe(sql);
  });
  it.each([undefined, "", "http://localhost/db", "postgres://localhost/"])(
    "refuses an absent or non-PostgreSQL target (%s) before connecting",
    async (url) => {
      await expect(prepareEveWorkflow(url)).rejects.toThrow(
        "An explicit PostgreSQL DATABASE_URL is required",
      );
    },
  );
  it("refuses an incomplete install before connecting", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-workflow-test-"));
    try {
      await expect(
        assertPatchedWorkflowPackage(directory),
      ).rejects.toMatchObject({
        code: "WORKFLOW_INSTALLATION_INVALID",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each([
    ["{broken", "WORKFLOW_INSTALLATION_INVALID"],
    ['{"version":"5.9.0"}', "WORKFLOW_PATCH_MISSING"],
  ])("classifies malformed or missing artifacts", async (manifest, code) => {
    const directory = await mkdtemp(join(tmpdir(), "lantern-workflow-test-"));
    try {
      await writeFile(join(directory, "package.json"), manifest);
      await expect(
        assertPatchedWorkflowPackage(directory),
      ).rejects.toMatchObject({ code });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each(["5.0.3", "5.0.5", "5.9.0"])(
    "refuses an unpatched or unverified version (%s)",
    async (version) => {
      const directory = await mkdtemp(join(tmpdir(), "lantern-workflow-test-"));
      try {
        await writeFile(
          join(directory, "package.json"),
          JSON.stringify({ version }),
        );
        await mkdir(join(directory, "dist"));
        await writeFile(join(directory, "dist/queue.js"), "unpatched queue");
        await expect(assertPatchedWorkflowPackage(directory)).rejects.toThrow(
          version === "5.9.0"
            ? "queue ownership patch is missing"
            : "Unverified PostgreSQL Workflow package version",
        );
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});
