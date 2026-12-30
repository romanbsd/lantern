import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertPreflight,
  assertTaskScope,
  checkTask,
  checkoutPreflight,
  parseTaskOptions,
  prepareTaskReview,
  readTaskManifest,
  verifyTask,
} from "../development-task.mjs";

import { runPhase } from "../development-lib.mjs";
import { artifactBase } from "../../skills/opencodereview/scripts/review-lib.mjs";

const roots: string[] = [];
it("loads the OCR wrapper preflight without a top-level await cycle", () => {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../review-slice.mjs", import.meta.url)),
      "--from",
      "HEAD~1",
      "--preview",
    ],
    { encoding: "utf8", timeout: 5_000 },
  );
  expect("error" in result ? result.error : undefined).toBeUndefined();
  expect(result.status).not.toBe(13);
  expect(result.stderr).not.toContain("unsettled top-level await");
});

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lantern-fast-task-")));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  mkdirSync(join(root, ".lantern-dev"));
  mkdirSync(join(root, "packages/adapters/src"), { recursive: true });
  mkdirSync(join(root, "scripts/test"), { recursive: true });
  writeFileSync(
    join(root, "scripts/test/example.test.ts"),
    "// Declared fixture test; execution is supplied by the trusted test runner seam.\n",
  );
  writeFileSync(
    join(root, "packages/adapters/src/local.ts"),
    "export const result = 1;\n",
  );
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(
    join(root, "packages/adapters/src/local.ts"),
    "export const result = 2;\n",
  );
  const path = join(root, ".lantern-dev/task.json");
  const manifest = {
    schemaVersion: 1,
    kind: "development-task",
    taskId: "1",
    base,
    ownedPaths: ["packages/adapters/src/local.ts"],
    tests: ["scripts/test/example.test.ts"],
  };
  writeFileSync(path, JSON.stringify(manifest));
  return { root, path, manifest, git };
}
function checked(
  root: string,
  contents = " Test Files  1 passed (1)\n Tests  2 passed (2)\n",
) {
  const log = join(root, ".lantern-dev/focused.log");
  writeFileSync(log, contents, { mode: 0o600 });
  return {
    status: "passed",
    reportPath: join(root, ".lantern-dev/check.json"),
    phases: [{ name: "focused", elapsedMs: 2, exitCode: 0, log }],
  };
}
const staticRunner = async (
  name: string,
  _command: string,
  _args: string[],
  options: { root: string; directory: string },
) => {
  const log = join(options!.directory!, `${name}.log`);
  writeFileSync(log, "");
  return { name, elapsedMs: 1, exitCode: 0, log };
};

describe("bounded task scope and preflight", () => {
  it.each([".env.example", ".env.compose.example"])(
    "allows only the public root template %s",
    (publicTemplate) => {
      const f = fixture();
      f.manifest.ownedPaths.push(publicTemplate);
      writeFileSync(f.path, JSON.stringify(f.manifest));
      expect(readTaskManifest(f.root, f.path).ownedPaths).toContain(
        publicTemplate,
      );
    },
  );

  it.each([
    ".env",
    ".env.pilot",
    ".env.production",
    "nested/.env.example",
    ".env.example/secret",
    ".git/config",
  ])("still refuses private or nested environment paths: %s", (privatePath) => {
    const f = fixture();
    f.manifest.ownedPaths.push(privatePath);
    writeFileSync(f.path, JSON.stringify(f.manifest));
    expect(() => readTaskManifest(f.root, f.path)).toThrow(
      "Use an exact repository source path",
    );
  });
  it("measures explicit changed paths and conservatively raises safety risks", () => {
    const f = fixture();
    expect(
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)),
    ).toMatchObject({
      paths: ["packages/adapters/src/local.ts"],
      productionFiles: 1,
      changedLines: 2,
      risk: "routine",
    });
    f.manifest.ownedPaths.push("packages/adapters/src/auth.ts");
    writeFileSync(
      join(f.root, "packages/adapters/src/auth.ts"),
      "export const policy = true;\n",
    );
    writeFileSync(f.path, JSON.stringify(f.manifest));
    expect(assertTaskScope(f.root, readTaskManifest(f.root, f.path)).risk).toBe(
      "high",
    );
  });
  it("classifies only scoped development tests and documentation as routine", () => {
    const cases = [
      {
        paths: [
          "scripts/test/policy.test.ts",
          "skills/demo/tests/check.test.mjs",
          "docs/guide.md",
          "AGENTS.md",
          "README.md",
          "skills/demo/SKILL.md",
          "skills/demo/references/guide.md",
        ],
        risk: "routine",
      },
      {
        paths: ["scripts/run.mjs"],
        risk: "high",
      },
      { paths: ["scripts/test/fixture.ts"], risk: "high" },
      { paths: ["scripts/test/settings.config.json"], risk: "high" },
      { paths: ["skills/demo/SKILL.sh"], risk: "high" },
      { paths: ["skills/demo/tests/helper.ts"], risk: "high" },
      {
        paths: ["skills/demo/tests/settings.config.json"],
        risk: "high",
      },
      {
        paths: ["packages/db/schema.md"],
        risk: "high",
      },
      {
        paths: ["packages/db/persistence.test.ts"],
        risk: "high",
      },
      {
        paths: ["product-packs/demo/policy.md"],
        risk: "high",
      },
      { paths: ["scripts/check.test.ts"], risk: "high" },
      {
        paths: ["scripts/test/ok.test.ts", "scripts/run.mjs"],
        risk: "high",
      },
      {
        paths: ["README.md"],
        risk: "high",
        manifestRisk: "high",
      },
    ];
    for (const { paths, risk, manifestRisk } of cases) {
      const f = fixture();
      for (const path of paths) {
        const target = join(f.root, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, "// scoped change\n");
      }
      f.manifest.ownedPaths.push(...paths);
      writeFileSync(
        f.path,
        JSON.stringify({
          ...f.manifest,
          ...(manifestRisk ? { risk: manifestRisk } : {}),
        }),
      );
      expect(
        assertTaskScope(f.root, readTaskManifest(f.root, f.path)).risk,
      ).toBe(risk);
    }
  });
  it("retains high risk from the old side of an allowed-path rename", () => {
    const f = fixture();
    mkdirSync(join(f.root, "scripts"), { recursive: true });
    writeFileSync(join(f.root, "scripts/run.mjs"), "// old path\n");
    f.git("add", "scripts/run.mjs");
    f.git("commit", "-qm", "add executable");
    f.manifest.base = f.git("rev-parse", "HEAD");
    f.git("mv", "scripts/run.mjs", "scripts/test/renamed.test.ts");
    f.manifest.ownedPaths.push(
      "scripts/run.mjs",
      "scripts/test/renamed.test.ts",
    );
    writeFileSync(f.path, JSON.stringify(f.manifest));
    expect(assertTaskScope(f.root, readTaskManifest(f.root, f.path)).risk).toBe(
      "high",
    );
  });
  it("requires focused tests when only a test entry changes", () => {
    const f = fixture();
    f.git("checkout", "--", "packages/adapters/src/local.ts");
    writeFileSync(
      join(f.root, "scripts/test/example.test.ts"),
      "// changed test\n",
    );
    f.manifest.ownedPaths = ["scripts/test/example.test.ts"];
    f.manifest.tests = [];
    writeFileSync(f.path, JSON.stringify(f.manifest));
    expect(() =>
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)),
    ).toThrow("Implementation tasks require explicit behavior tests");
  });
  it("refuses unowned files, including the old side of a rename", () => {
    const f = fixture();
    f.git(
      "mv",
      "packages/adapters/src/local.ts",
      "packages/adapters/src/new.ts",
    );
    f.manifest.ownedPaths = ["packages/adapters/src/new.ts"];
    writeFileSync(f.path, JSON.stringify(f.manifest));
    expect(() =>
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)),
    ).toThrow("unowned paths");
  });
  it("rejects unsafe, glob and duplicate ownership before any runner", () => {
    const f = fixture();
    for (const ownedPaths of [
      ["../escape"],
      ["packages/**"],
      [".env"],
      [".git/config"],
      ["packages/adapters/src/local.ts", "packages/adapters/src/local.ts"],
    ]) {
      writeFileSync(f.path, JSON.stringify({ ...f.manifest, ownedPaths }));
      expect(() => readTaskManifest(f.root, f.path)).toThrow();
    }
  });
  it("treats Next dynamic route brackets as literal owned paths", () => {
    const f = fixture();
    const route =
      "apps/cms/src/app/(operator)/applications/[applicationId]/page.tsx";
    mkdirSync(dirname(join(f.root, route)), { recursive: true });
    writeFileSync(join(f.root, route), "export default function Page() {}\n");
    f.manifest.ownedPaths.push(route);
    writeFileSync(f.path, JSON.stringify(f.manifest));
    expect(
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)).paths,
    ).toEqual([route, "packages/adapters/src/local.ts"]);

    const lookalike = "apps/cms/src/app/(operator)/applications/a/page.tsx";
    mkdirSync(dirname(join(f.root, lookalike)), { recursive: true });
    writeFileSync(
      join(f.root, lookalike),
      "export default function Page() {}\n",
    );
    expect(() =>
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)),
    ).toThrow("unowned paths");
  });
  it("requires a deliberate larger review plan and explicit behavior tests", () => {
    const f = fixture();
    writeFileSync(
      join(f.root, "packages/adapters/src/local.ts"),
      "export const value = 2;\n".repeat(501),
    );
    expect(() =>
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)),
    ).toThrow("routine review boundary");
    writeFileSync(
      f.path,
      JSON.stringify({
        ...f.manifest,
        reviewPlan: {
          reason: "One generated compatibility table independently tested",
          maxProductionFiles: 1,
          maxChangedLines: 600,
        },
      }),
    );
    expect(
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)).changedLines,
    ).toBeGreaterThan(500);
    writeFileSync(f.path, JSON.stringify({ ...f.manifest, tests: [] }));
    expect(() =>
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)),
    ).toThrow("routine review boundary");
    writeFileSync(
      join(f.root, "packages/adapters/src/local.ts"),
      "export const value = 2;\n",
    );
    expect(() =>
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)),
    ).toThrow("explicit behavior tests");
  });
  it("refuses source symlinks instead of reading their target", () => {
    const f = fixture();
    rmSync(join(f.root, "packages/adapters/src/local.ts"));
    symlinkSync(f.path, join(f.root, "packages/adapters/src/local.ts"));
    expect(() =>
      assertTaskScope(f.root, readTaskManifest(f.root, f.path)),
    ).toThrow("non-symlink");
  });
  it("persists actual failed test execution and refuses zero/skipped proof", async () => {
    const f = fixture();
    for (const summary of [
      " Tests  0 passed\n",
      " Tests  1 passed | 1 skipped\n",
      " Tests  1 failed\n",
      "no tests summary",
    ]) {
      const result = await checkTask(
        { manifest: f.path },
        {
          root: f.root,
          runner: staticRunner,
          preflight: () => ({ status: "passed" }),
          devCheck: async () => checked(f.root, summary),
        },
      );
      expect(result.status).toBe("failed");
      expect("error" in result ? result.error : undefined).toMatch(
        /execute and pass/,
      );
      expect(
        JSON.parse(readFileSync(result.reportPath, "utf8")).acceptance,
      ).toBe(false);
    }
  });
  it("retains successful precommit checks across a source-identical commit and rejects later drift", async () => {
    const f = fixture();
    const result = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        runner: staticRunner,
        preflight: () => ({ status: "passed" }),
        devCheck: async () => checked(f.root),
      },
    );
    expect(result.status).toBe("passed");
    f.git("add", "packages/adapters/src/local.ts");
    f.git("commit", "-qm", "change");
    expect(
      assertPreflight(f.root, f.path, result.reportPath).report.status,
    ).toBe("passed");
    writeFileSync(
      join(f.root, "packages/adapters/src/local.ts"),
      "export const result = 3;\n",
    );
    expect(() => assertPreflight(f.root, f.path, result.reportPath)).toThrow(
      "stale task preflight",
    );
  });
  it("detects source mutations while the real check entrypoint is running", async () => {
    const f = fixture();
    const result = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        runner: staticRunner,
        preflight: () => ({ status: "passed" }),
        devCheck: async () => {
          writeFileSync(
            join(f.root, "packages/adapters/src/local.ts"),
            "export const result = 99;\n",
          );
          return checked(f.root);
        },
      },
    );
    expect(result.status).toBe("failed");
    expect("error" in result ? result.error : undefined).toBe(
      "Source changed during task checks",
    );
  });
  it("refuses a missing declared test before invoking a runner", async () => {
    const f = fixture();
    writeFileSync(
      f.path,
      JSON.stringify({
        ...f.manifest,
        tests: ["scripts/test/missing.test.ts"],
      }),
    );
    let calls = 0;
    await expect(
      checkTask(
        { manifest: f.path },
        {
          root: f.root,
          devCheck: async () => {
            calls++;
            return checked(f.root);
          },
        },
      ),
    ).rejects.toThrow("Declared behavior test is missing");
    expect(calls).toBe(0);
  });
  it("rejects a passing runner that omitted one declared test file", async () => {
    const f = fixture();
    const extra = "scripts/test/extra.test.ts";
    writeFileSync(join(f.root, extra), "// Second declared test fixture\n");
    writeFileSync(
      f.path,
      JSON.stringify({
        ...f.manifest,
        ownedPaths: [...f.manifest.ownedPaths, extra],
        tests: [...f.manifest.tests, extra],
      }),
    );
    const result = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        runner: staticRunner,
        preflight: () => ({ status: "passed" }),
        devCheck: async () => checked(f.root),
      },
    );
    expect(result.status).toBe("failed");
    expect("error" in result ? result.error : undefined).toMatch(
      /all declared files/,
    );
  });
  it("executes real Node tests, accepting success and rejecting an actual assertion failure", async () => {
    const f = fixture();
    mkdirSync(join(f.root, "scripts/test"), { recursive: true });
    const test = "scripts/test/example.test.mjs";
    f.manifest.ownedPaths.push(test);
    Object.assign(f.manifest, { tests: [test] });
    writeFileSync(f.path, JSON.stringify(f.manifest));
    writeFileSync(
      join(f.root, test),
      "import test from 'node:test'; import assert from 'node:assert/strict'; test('independent arithmetic',()=>assert.equal(2+2,5));\n",
    );
    const result = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        preflight: () => ({ status: "passed" }),
        devCheck: async () => ({
          status: "passed",
          reportPath: "unused",
          phases: [],
        }),
      },
    );
    expect(result.status).toBe("failed");
    expect("error" in result ? result.error : undefined).toMatch(
      /Node behavior tests failed/,
    );
    expect(readFileSync(result.phases[0]!.log, "utf8")).toContain(
      "AssertionError",
    );
    writeFileSync(
      join(f.root, test),
      "import test from 'node:test'; import assert from 'node:assert/strict'; test('independent arithmetic',()=>assert.equal(2+2,4));\n",
    );
    const passed = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        runner: async (
          name: string,
          command: string,
          args: string[],
          options: { root: string; directory: string },
        ) =>
          name === "node-tests"
            ? runPhase(name, command, args, options)
            : staticRunner(name, command, args, options),
        preflight: () => ({ status: "passed" }),
        devCheck: async () => ({
          status: "passed",
          reportPath: "unused",
          phases: [],
        }),
      },
    );
    expect(passed.status).toBe("passed");
  });
  it("fails missing checkout prerequisites before dispatching checks", async () => {
    const f = fixture();
    writeFileSync(join(f.root, "pnpm-lock.yaml"), "fixture\n");
    expect(() => checkoutPreflight(f.root)).toThrow("Missing TypeScript");
    rmSync(join(f.root, "pnpm-lock.yaml"));
    let calls = 0;
    const result = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        preflight: () => {
          throw new Error("missing submodule pin");
        },
        devCheck: async () => {
          calls++;
          return checked(f.root);
        },
      },
    );
    expect(result.status).toBe("failed");
    expect("error" in result ? result.error : undefined).toBe(
      "missing submodule pin",
    );
    expect(calls).toBe(0);
  });
  it("cannot turn passing focused checks into reviewed acceptance", async () => {
    const f = fixture();
    const result = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        runner: staticRunner,
        preflight: () => ({ status: "passed" }),
        devCheck: async () => checked(f.root),
      },
    );
    f.git("add", "packages/adapters/src/local.ts");
    f.git("commit", "-qm", "change");
    expect(() =>
      verifyTask(
        { manifest: f.path, preflight: result.reportPath },
        { root: f.root },
      ),
    ).toThrow("Clean exact-range review");
  });
  it("rejects malformed or repeated CLI options", () => {
    expect(parseTaskOptions(["check", "--manifest", "task.json"])).toEqual({
      command: "check",
      manifest: "task.json",
    });
    for (const args of [
      ["verify", "--manifest", "x"],
      ["check", "--manifest", "x", "--manifest", "y"],
      ["check", "--manifest"],
    ])
      expect(() => parseTaskOptions(args)).toThrow();
  });
  it("checks final source and log receipts before the paid review boundary", async () => {
    const f = fixture();
    const result = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        runner: staticRunner,
        preflight: () => ({ status: "passed" }),
        devCheck: async () => checked(f.root),
      },
    );
    f.git("add", "packages/adapters/src/local.ts");
    f.git("commit", "-qm", "change");
    const authorization = join(f.root, ".lantern-dev/auth.json");
    writeFileSync(authorization, JSON.stringify({ reviewMode: "primary" }), {
      mode: 0o600,
    });
    let calls = 0;
    const dependencies = {
      root: f.root,
      prepareReview: () => {
        calls++;
        expect(artifactBase(f.root)).toBe(join(f.root, ".lantern-dev"));
        return { selected: 1, excluded: 0 };
      },
    };
    const options = {
      manifest: f.path,
      preflight: result.reportPath,
      authorization,
      backgroundFile: ".lantern-dev/context.md",
    };
    expect(await prepareTaskReview(options, dependencies)).toMatchObject({
      status: "review_required",
      selected: 1,
    });
    expect(calls).toBe(1);
    writeFileSync(
      join(f.root, ".lantern-dev/focused.log"),
      " Tests 0 passed\n",
    );
    await expect(prepareTaskReview(options, dependencies)).rejects.toThrow(
      "stale task preflight",
    );
    expect(calls).toBe(1);
  });
  it("refuses a non-primary authorization on the chosen primary lane", async () => {
    const f = fixture();
    const result = await checkTask(
      { manifest: f.path },
      {
        root: f.root,
        runner: staticRunner,
        preflight: () => ({ status: "passed" }),
        devCheck: async () => checked(f.root),
      },
    );
    f.git("add", "packages/adapters/src/local.ts");
    f.git("commit", "-qm", "change");
    const authorization = join(f.root, ".lantern-dev/auth.json");
    writeFileSync(authorization, JSON.stringify({ reviewMode: "recovery" }));
    let calls = 0;
    await expect(
      prepareTaskReview(
        {
          manifest: f.path,
          preflight: result.reportPath,
          ...{ authorization },
          backgroundFile: "context.md",
        },
        {
          root: f.root,
          prepareReview: () => {
            calls++;
            return {};
          },
        },
      ),
    ).rejects.toThrow("reviewMode:primary");
    expect(calls).toBe(0);
  });
});
