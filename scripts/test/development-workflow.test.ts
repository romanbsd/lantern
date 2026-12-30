import { describe, it, expect, vi, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { noNativeReviewSlotForAllowanceTests } from "../../skills/opencodereview/scripts/native-review-slot.mjs";
import {
  classifyReview,
  parseReviewOptions,
  reviewSlice as reviewSliceWithGraph,
  reviewExitCode,
  createReviewContext,
  validateReviewContext,
} from "../review-slice.mjs";
import { reviewGroupStep as guardedReviewGroupStep } from "../development-review-groups.mjs";
import { affectedPackages, sliceContext } from "../slice-context.mjs";
import {
  fingerprint,
  runPhase,
  isDevelopmentScript,
} from "../development-lib.mjs";
import { devCheck, planChecks, typedLintCacheLocation } from "../dev-check.mjs";
import { measurePhase } from "../measure-phase.mjs";
import { assessGraph } from "../development-doctor.mjs";
import {
  scopedGraphArguments,
  graphProject,
  bridgeHandlers,
} from "../development-graph-mcp.mjs";
import {
  configureTools,
  configuredDevelopmentTools,
} from "../configure-development-tools.mjs";

const directories: string[] = [];
// These tests exercise review manifests, not external MCP processes. Graph
// readiness/refusal is tested independently in development-graph-readiness.
const reviewSlice = (
  options: Parameters<typeof reviewSliceWithGraph>[0],
  dependencies: NonNullable<Parameters<typeof reviewSliceWithGraph>[1]>,
) =>
  reviewSliceWithGraph(options, {
    versionProbe: async () =>
      "open-code-review v1.13.1+lantern.1 (8eb8334+reasoning-replay) darwin/arm64",
    ...dependencies,
    nativeReviewSlot: noNativeReviewSlotForAllowanceTests,
    graphProbe: async () => ({ status: "ready" }),
    runner: async (
      name: string,
      command: string,
      args: string[],
      phaseOptions: NonNullable<Parameters<typeof runPhase>[3]> & {
        env: NodeJS.ProcessEnv;
      },
    ) => {
      const phase = await dependencies.runner!(
        name,
        command,
        args,
        phaseOptions,
      );
      if (name === "preview")
        writeFileSync(
          args[args.indexOf("--output") + 1]!,
          JSON.stringify({
            files: [{ path: "packages/db/src/store.ts", will_review: true }],
            total_files: 1,
            reviewable_count: 1,
            excluded_count: 0,
          }),
        );
      const log = join(dependencies.root!, ".lantern-dev", `${name}.log`);
      writeFileSync(log, "");
      return { ...phase, log };
    },
  });
afterEach(() => {
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
});
function temporary() {
  const root = mkdtempSync(join(tmpdir(), "lantern-dev-test-"));
  directories.push(root);
  return root;
}
function fixture() {
  const root = temporary();
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  mkdirSync(join(root, "packages"));
  mkdirSync(join(root, "apps"));
  writeFileSync(join(root, "source.txt"), "one\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "source.txt"), "two\n");
  git("add", ".");
  git("commit", "-qm", "change");
  return { root, git, range: { base, head: git("rev-parse", "HEAD") } };
}
function typedLintFixture() {
  const root = temporary();
  mkdirSync(join(root, "packages/contracts/dist"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(
    join(root, "packages/contracts/package.json"),
    JSON.stringify({ name: "@fixture/contracts", types: "dist/index.d.ts" }),
  );
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "NodeNext",
        moduleResolution: "NodeNext",
        target: "ES2022",
      },
      include: ["consumer.ts", "packages/**/*.d.ts"],
    }),
  );
  const tseslintUrl = pathToFileURL(
    execFileSync(
      process.execPath,
      ["-p", "require.resolve('typescript-eslint')"],
      { cwd: process.cwd(), encoding: "utf8" },
    ).trim(),
  ).href;
  writeFileSync(
    join(root, "eslint.config.mjs"),
    `import tseslint from ${JSON.stringify(tseslintUrl)};\n` +
      `export default tseslint.config(...tseslint.configs.strictTypeChecked, {\n` +
      `  languageOptions: { parserOptions: { project: ["./tsconfig.json"], tsconfigRootDir: import.meta.dirname } },\n` +
      `  rules: { "@typescript-eslint/no-unsafe-call": "error" },\n` +
      `});\n`,
  );
  writeFileSync(
    join(root, "consumer.ts"),
    "import { helper } from './packages/contracts/dist/index.js';\nhelper()();\n",
  );
  const pkg = {
    name: "@fixture/contracts",
    path: "packages/contracts",
    dependencies: [],
    scripts: {},
  };
  const lint = (cacheLocation?: string) => {
    const result = spawnSync(
      process.execPath,
      [
        join(process.cwd(), "node_modules/eslint/bin/eslint.js"),
        "--no-config-lookup",
        "--config",
        "eslint.config.mjs",
        ...(cacheLocation
          ? ["--cache", "--cache-location", cacheLocation]
          : []),
        "--format",
        "json",
        "--debug",
        "consumer.ts",
      ],
      { cwd: root, encoding: "utf8" },
    );
    const report = result.stdout.trim()
      ? (
          JSON.parse(result.stdout) as {
            messages: {
              ruleId: string | null;
              message: string;
              line: number;
              column: number;
              endLine?: number;
              endColumn?: number;
              severity: number;
            }[];
          }[]
        )[0]
      : undefined;
    return {
      status: result.status,
      debug: result.stderr,
      messages: (report?.messages ?? []).map(
        ({ ruleId, message, line, column, endLine, endColumn, severity }) => ({
          ruleId,
          message,
          line,
          column,
          endLine,
          endColumn,
          severity,
        }),
      ),
      error: result.error,
    };
  };
  return { root, pkg, lint };
}
function cmsLintFixture() {
  const root = temporary();
  mkdirSync(join(root, "apps/cms/src"), { recursive: true });
  mkdirSync(join(root, "apps/cms/test"), { recursive: true });
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
  symlinkSync(join(process.cwd(), "node_modules"), join(root, "node_modules"));
  symlinkSync(
    join(process.cwd(), "scripts/development-lib.mjs"),
    join(root, "scripts/development-lib.mjs"),
  );
  writeFileSync(
    join(root, "eslint.config.js"),
    readFileSync(join(process.cwd(), "eslint.config.js")),
  );
  writeFileSync(
    join(root, "tsconfig.lint.json"),
    JSON.stringify({ include: [] }),
  );
  const pkg = {
    name: "@fixture/cms",
    path: "apps/cms",
    dependencies: [],
    scripts: {},
  };
  writeFileSync(join(root, "apps/cms/package.json"), JSON.stringify(pkg));
  writeFileSync(
    join(root, "apps/cms/tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "NodeNext",
        moduleResolution: "NodeNext",
        target: "ES2022",
      },
      include: ["src/**/*.ts", "src/**/*.tsx"],
    }),
  );
  const source = "apps/cms/src/typed-source.ts";
  writeFileSync(
    join(root, source),
    "export function hasValue(value: string) { return value !== null; }\n",
  );
  const ignoredTest = "apps/cms/test/ignored.test.ts";
  writeFileSync(join(root, ignoredTest), "export {};\n");
  return { root, pkg, source, ignoredTest };
}
const item = {
  item_id: "store",
  path: "packages/db/src/store.ts",
  fingerprint: "abc",
};
function evidence(range = { base: "base", head: "head" }) {
  return {
    status: "complete",
    session_id: "session",
    comments: [],
    manifest: {
      terminal_state: "complete",
      input: { resolved_base: range.base, resolved_head: range.head },
      coverage: {
        selected: [item],
        completed: [item],
        reused: [],
        failed: [],
        waived: [],
      },
    },
    tool_calls: { failure: 0 },
    summary: {
      total_tokens: 100,
      input_tokens: 80,
      output_tokens: 20,
      cache_read_tokens: 60,
    },
  };
}
describe("fail-closed OCR evidence", () => {
  it("applies the runtime refusal to grouped dispatch after valid previews", async () => {
    const f = fixture();
    const seedDirectory = join(f.root, ".lantern-dev", "seed");
    mkdirSync(seedDirectory, { recursive: true });
    const seedPath = join(seedDirectory, "report.json");
    const selected = {
      item_id: "source",
      path: "source.txt",
      fingerprint: "source-change",
    };
    const currentHash = fingerprint(f.root);
    const context = createReviewContext();
    writeFileSync(
      seedPath,
      JSON.stringify({
        schemaVersion: 1,
        kind: "ocr-review",
        range: f.range,
        inputSha256: currentHash,
        reviewContext: context,
      }),
    );
    writeFileSync(
      join(seedDirectory, "ocr.json"),
      JSON.stringify({
        manifest: {
          input: {
            resolved_base: f.range.base,
            resolved_head: f.range.head,
          },
          coverage: { selected: [selected] },
        },
      }),
    );
    const calls: string[] = [];
    let versionProbeCalls = 0;
    let graphProbeCalls = 0;

    await expect(
      guardedReviewGroupStep(
        { repo: f.root, seed: seedPath, groupSize: 1 },
        {
          versionProbe: async () => {
            versionProbeCalls++;
            return "open-code-review v1.13.1 (stock) darwin/arm64";
          },
          graphProbe: async () => {
            graphProbeCalls++;
            return { status: "ready" };
          },
          runner: async (name: string, _command: string, args: string[]) => {
            calls.push(name);
            if (name.startsWith("preview")) {
              const outputPath = args[args.indexOf("--output") + 1];
              if (outputPath === undefined)
                throw new Error("missing preview output path");
              writeFileSync(
                outputPath,
                JSON.stringify({
                  files: [{ path: "source.txt", will_review: true }],
                }),
              );
            }
            return {
              name,
              exitCode: 0,
              elapsedMs: 1,
              log: "fixture.log",
            };
          },
        },
      ),
    ).rejects.toThrow(
      "Stock OCR v1.13.0 and v1.13.1 lack the required reasoning replay repair; follow docs/ocr-local-repair.md before review dispatch",
    );

    expect(calls).toEqual(["preview", "preview-group"]);
    expect(versionProbeCalls).toBe(1);
    expect(graphProbeCalls).toBe(0);
  });

  it("validates bounded review context without trusting its digest", () => {
    const context = createReviewContext("one scoped settlement");
    expect(validateReviewContext(context)).toEqual(context);
    for (const bad of [
      undefined,
      { ...context, sha256: "changed" },
      { ...context, background: " " },
      { ...context, background: "x".repeat(8001) },
    ])
      expect(() => validateReviewContext(bad)).toThrow("review context");
  });
  it("explains reserved guidance space and refuses an oversized combined brief before OCR", async () => {
    const f = fixture();
    const path = join(temporary(), "brief.md");
    writeFileSync(path, "x".repeat(7900));
    let calls = 0;
    await expect(
      reviewSlice(
        parseReviewOptions(["--from", f.range.base, "--background-file", path]),
        {
          root: f.root,
          runner: async () => {
            calls++;
            throw new Error("must not run");
          },
        },
      ),
    ).rejects.toThrow(
      /including built-in guidance; supplied brief may contain at most/,
    );
    expect(calls).toBe(0);
  });
  it("retains failed null-comment diagnostics without accepting malformed or stale evidence", () => {
    const raw = { ...evidence(), status: "failed", comments: null };
    raw.manifest.terminal_state = "failed";
    raw.manifest.coverage.completed = [];
    raw.manifest.coverage.failed = [{ classification: "timeout" }] as never[];
    raw.tool_calls.failure = 2;
    expect(classifyReview(raw, { base: "base", head: "head" })).toMatchObject({
      status: "incomplete",
      sessionId: "session",
      terminalState: "failed",
      toolFailures: 2,
      failureClassifications: ["timeout"],
      coverage: { selected: 1, completed: 0, failed: 1 },
      metrics: { total_tokens: 100 },
    });
    expect(
      classifyReview(
        { ...evidence(), comments: null },
        { base: "base", head: "head" },
      ).status,
    ).toBe("invalid");
    expect(
      classifyReview(raw, { base: "base", head: "other" }),
    ).not.toHaveProperty("sessionId");
    expect(
      classifyReview({ ...raw, summary: null }, { base: "base", head: "head" }),
    ).not.toHaveProperty("sessionId");
  });
  it("persists nonzero null-comment failures and resumes only the unchanged report", async () => {
    const f = fixture(),
      calls: string[][] = [];
    let failed = true;
    const runner = async (name: string, _command: string, args: string[]) => {
      calls.push(args);
      if (name === "review") {
        const raw = { ...evidence(f.range), comments: failed ? null : [] };
        if (failed) {
          raw.status = raw.manifest.terminal_state = "failed";
          raw.manifest.coverage.completed = [];
          raw.manifest.coverage.failed = [
            { classification: "timeout" },
          ] as never[];
        }
        writeFileSync(args[args.indexOf("--output") + 1]!, JSON.stringify(raw));
      }
      return {
        name,
        exitCode: name === "review" && failed ? 1 : 0,
        elapsedMs: 12,
        log: "fixture.log",
      };
    };
    const brief = join(temporary(), "brief.md");
    writeFileSync(
      brief,
      "One app-scoped settlement; completed output survives cancellation.",
    );
    const options = parseReviewOptions([
      "--from",
      f.range.base,
      "--background-file",
      brief,
    ]);
    const first = await reviewSlice(options, { root: f.root, runner });
    const persisted = JSON.parse(readFileSync(first.reportPath, "utf8"));
    expect(persisted.result).toMatchObject({
      status: "failed",
      sessionId: "session",
      failureClassifications: ["timeout"],
    });
    expect(
      "reason" in persisted.result ? persisted.result.reason : undefined,
    ).toContain("exit 1");
    const reviewArgs = calls[1]!;
    expect(reviewArgs[reviewArgs.indexOf("--timeout") + 1]).toBe("4");
    expect(reviewArgs[reviewArgs.indexOf("--background") + 1]).toContain(
      "node_modules",
    );
    failed = false;
    const resumed = await reviewSlice(
      {
        from: "from" in options ? options.from : undefined,
        to: options.to,
        budget: options.budget,
        resume: first.reportPath,
      },
      { root: f.root, runner },
    );
    expect(resumed.result.status).toBe("clean");
    expect(calls).toHaveLength(3);
    expect(calls[2]).toContain("--resume");
    expect(calls[2]![calls[2]!.indexOf("--background") + 1]).toBe(
      persisted.reviewContext.background,
    );
    expect(persisted.reviewContext.background).toContain(
      "completed output survives cancellation",
    );
    writeFileSync(brief, "Changed requirements");
    await expect(
      reviewSlice(
        { ...options, resume: first.reportPath },
        { root: f.root, runner },
      ),
    ).rejects.toThrow("Cannot resume changed OCR review context");
    expect(calls).toHaveLength(3);
    const legacy = { ...persisted };
    delete legacy.reviewContext;
    writeFileSync(first.reportPath, JSON.stringify(legacy));
    await expect(
      reviewSlice(
        { ...options, resume: first.reportPath },
        { root: f.root, runner },
      ),
    ).rejects.toThrow("review context");
    expect(calls).toHaveLength(3);
    expect(
      JSON.parse(readFileSync(first.reportPath, "utf8")).result.status,
    ).toBe("failed");
  });
  it("keeps preview and incomplete review out of the successful acceptance exit code", () => {
    expect(reviewExitCode("clean")).toBe(0);
    expect(reviewExitCode("preview_only")).toBe(2);
    for (const status of [
      "incomplete",
      "findings",
      "stale",
      "failed",
      "not_reviewed",
    ])
      expect(reviewExitCode(status)).toBe(1);
  });
  it("distinguishes completed findings from a clean review and preserves token accounting", () => {
    expect(
      classifyReview(evidence(), { base: "base", head: "head" }),
    ).toMatchObject({
      status: "clean",
      findings: 0,
      metrics: { total_tokens: 100, cache_read_tokens: 60 },
    });
    const raw = { ...evidence(), comments: [{ message: "real issue" }] };
    expect(classifyReview(raw, { base: "base", head: "head" })).toMatchObject({
      status: "findings",
      findings: 1,
    });
  });
  it.each(["partial", "failed", "skipped"])(
    "never accepts %s with zero findings",
    (status) => {
      expect(
        classifyReview(
          { ...evidence(), status },
          { base: "base", head: "head" },
        ).status,
      ).not.toBe("clean");
    },
  );
  it("refuses unknown fields, wrong ranges, missing coverage, failed tools and waivers as acceptance", () => {
    expect(classifyReview({}, { base: "base", head: "head" }).status).toBe(
      "invalid",
    );
    expect(
      classifyReview(evidence(), { base: "base", head: "changed" }).status,
    ).toBe("stale");
    const failed = evidence();
    failed.tool_calls.failure = 1;
    expect(classifyReview(failed, { base: "base", head: "head" }).status).toBe(
      "incomplete",
    );
    const missing = evidence();
    missing.manifest.coverage.completed = [];
    expect(classifyReview(missing, { base: "base", head: "head" }).status).toBe(
      "incomplete",
    );
  });
  it("requires the exact selected fingerprint and disjoint completed/reused identities", () => {
    const wrong = evidence();
    wrong.manifest.coverage.completed = [{ ...item, fingerprint: "different" }];
    expect(classifyReview(wrong, { base: "base", head: "head" }).status).toBe(
      "incomplete",
    );
    const duplicate = evidence();
    Object.assign(duplicate.manifest.coverage, { reused: [item] });
    expect(
      classifyReview(duplicate, { base: "base", head: "head" }).status,
    ).toBe("incomplete");
    const resumed = evidence();
    resumed.manifest.coverage.completed = [];
    Object.assign(resumed.manifest.coverage, { reused: [item] });
    expect(classifyReview(resumed, { base: "base", head: "head" }).status).toBe(
      "clean",
    );
    const empty = evidence();
    empty.manifest.coverage.selected = [];
    empty.manifest.coverage.completed = [];
    expect(classifyReview(empty, { base: "base", head: "head" }).status).toBe(
      "not_reviewed",
    );
  });
  it("rejects provider/model overrides, invalid budgets and preview/resume combinations", () => {
    expect(() =>
      parseReviewOptions(["--from", "base", "--model", "x"]),
    ).toThrow(/Unsupported/);
    expect(() =>
      parseReviewOptions(["--from", "base", "--provider", "x"]),
    ).toThrow(/Unsupported/);
    expect(() =>
      parseReviewOptions(["--from", "base", "--budget", "NaN"]),
    ).toThrow(/integer/);
    expect(() =>
      parseReviewOptions(["--from", "base", "--preview", "--resume", "x"]),
    ).toThrow(/separate/);
  });
  it("invokes configured OCR, saves incomplete evidence, resumes unchanged inputs, and refuses changed inputs", async () => {
    const f = fixture(),
      calls: string[][] = [];
    let partial = true;
    const runner = async (name: string, command: string, args: string[]) => {
      expect(command).toBe("ocr");
      calls.push(args);
      if (name === "review") {
        const raw = evidence(f.range);
        if (partial) raw.status = "partial";
        writeFileSync(args[args.indexOf("--output") + 1]!, JSON.stringify(raw));
      }
      return { name, exitCode: 0, elapsedMs: 12, log: "fixture.log" };
    };
    const options = parseReviewOptions(["--from", f.range.base]);
    const first = await reviewSlice(options, { root: f.root, runner });
    expect(first.result.status).toBe("incomplete");
    expect(calls[1]).toContain("5000000");
    expect(calls.flat()).not.toContain("--provider");
    expect(calls.flat()).not.toContain("--model");
    partial = false;
    const resumed = await reviewSlice(
      { ...options, resume: first.reportPath },
      { root: f.root, runner },
    );
    expect(resumed.result.status).toBe("clean");
    expect(calls).toHaveLength(3);
    expect(calls[2]).toContain("--resume");
    expect(calls[2]).not.toContain("--preview");
    writeFileSync(join(f.root, "source.txt"), "changed\n");
    f.git("add", ".");
    f.git("commit", "-qm", "changed");
    await expect(
      reviewSlice(
        { ...options, resume: first.reportPath },
        { root: f.root, runner },
      ),
    ).rejects.toThrow(/Cannot resume/);
    expect(calls).toHaveLength(3);
  });
  it("records process failure and source changes without certifying review", async () => {
    const f = fixture();
    const result = await reviewSlice(
      parseReviewOptions(["--from", f.range.base]),
      {
        root: f.root,
        runner: async (name: string, _command: string, args: string[]) => {
          if (name === "review") {
            writeFileSync(
              args[args.indexOf("--output") + 1]!,
              JSON.stringify(evidence(f.range)),
            );
            writeFileSync(join(f.root, "source.txt"), "raced\n");
          }
          return { name, exitCode: 0, elapsedMs: 1, log: "fixture" };
        },
      },
    );
    expect(result.result.status).toBe("stale");
    expect(
      JSON.parse(readFileSync(result.reportPath, "utf8")).result.status,
    ).toBe("stale");
    const fresh = fixture();
    const failed = await reviewSlice(
      parseReviewOptions(["--from", fresh.range.base]),
      {
        root: fresh.root,
        runner: async (name: string) => ({
          name,
          exitCode: 7,
          elapsedMs: 1,
          log: "failure",
        }),
      },
    );
    expect(failed.result.status).toBe("failed");
  });
  it.each(["process", "coverage"])(
    "preserves %s failure diagnostics when source changes during review",
    async (failure) => {
      const f = fixture();
      const result = await reviewSlice(
        parseReviewOptions(["--from", f.range.base]),
        {
          root: f.root,
          runner: async (name: string, _command: string, args: string[]) => {
            if (name === "review") {
              const raw = evidence(f.range);
              if (failure === "coverage") raw.tool_calls.failure = 1;
              writeFileSync(
                args[args.indexOf("--output") + 1]!,
                JSON.stringify(raw),
              );
              writeFileSync(join(f.root, "source.txt"), "raced\n");
            }
            return {
              name,
              exitCode: name === "review" && failure === "process" ? 7 : 0,
              elapsedMs: 1,
              log: "fixture",
            };
          },
        },
      );
      expect(result.result.status).toBe(
        failure === "process" ? "failed" : "incomplete",
      );
      expect(
        "inputChanged" in result.result
          ? result.result.inputChanged
          : undefined,
      ).toBe(true);
      expect(
        "reason" in result.result ? result.result.reason : undefined,
      ).toMatch(/changed during review/);
      if (failure === "process")
        expect(
          "reason" in result.result ? result.result.reason : undefined,
        ).toMatch(/exit 7/);
      else
        expect(
          "toolFailures" in result.result
            ? result.result.toolFailures
            : undefined,
        ).toBe(1);
      expect(reviewExitCode(result.result.status)).toBe(1);
    },
  );
});
describe("measured development checks and context", () => {
  it("runs typed CMS source through its owning ESLint config and skips ignored tests", () => {
    const f = cmsLintFixture();
    const phases = planChecks(f.root, [f.source, f.ignoredTest], [f.pkg], []);
    const lint = phases.find((phase) => phase.name === "lint");
    expect(lint).toBeDefined();
    expect(lint?.command).toBe("./node_modules/.bin/eslint");
    expect(lint?.args).toContain(f.source);
    expect(lint?.args).not.toContain(f.ignoredTest);
    expect(lint?.args).toContain("--cache");
    expect(lint?.args).toContain(typedLintCacheLocation(f.root, [f.pkg]));

    const result = spawnSync(
      process.execPath,
      [
        join(process.cwd(), "node_modules/eslint/bin/eslint.js"),
        ...(lint?.args ?? []),
      ],
      { cwd: f.root, encoding: "utf8" },
    );
    expect("error" in result ? result.error : undefined).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "@typescript-eslint/no-unnecessary-condition",
    );
  });

  it("uses a real typed ESLint cache that changes identity with rebuilt declarations", () => {
    const f = typedLintFixture();
    mkdirSync(join(f.root, ".lantern-dev"), { recursive: true });
    writeFileSync(join(f.root, ".lantern-dev/eslint"), "retained legacy cache");
    const oldCache = typedLintCacheLocation(f.root, [f.pkg]);
    expect(oldCache).toMatch(/^\.lantern-dev\/eslint-[a-f0-9]{64}$/);
    const original = f.lint(oldCache);
    expect("error" in original ? original.error : undefined).toBeUndefined();
    expect(original.status).toBe(1);
    expect(
      original.messages.filter(
        (message) => message.ruleId === "@typescript-eslint/no-unsafe-call",
      ),
    ).toHaveLength(2);
    const warm = f.lint(oldCache);
    expect(warm.status).toBe(1);
    expect(warm.debug).toMatch(/Skipping file since it hasn't changed/i);

    writeFileSync(
      join(f.root, "packages/contracts/dist/index.d.ts"),
      "export declare function helper(): () => string;\n",
    );
    expect(typedLintCacheLocation(f.root, [f.pkg])).not.toBe(oldCache);
    const staleStaticCache = f.lint(oldCache);
    expect(staleStaticCache.status).toBe(1);
    expect(staleStaticCache.messages).toEqual(original.messages);
    const rebuiltCache = typedLintCacheLocation(f.root, [f.pkg]);
    const rebuilt = f.lint(rebuiltCache);
    expect(rebuilt.status).toBe(0);
    expect(rebuilt.messages).toEqual([]);

    writeFileSync(
      join(f.root, "packages/contracts/dist/index.d.ts"),
      "export declare function helper(): any;\n",
    );
    const changedTypeCache = typedLintCacheLocation(f.root, [f.pkg]);
    expect(changedTypeCache).not.toBe(rebuiltCache);
    const changedType = f.lint(changedTypeCache);
    const uncached = f.lint();
    expect(changedType.status).toBe(1);
    expect(uncached.status).toBe(1);
    expect(
      changedType.messages.filter(
        (message) => message.ruleId === "@typescript-eslint/no-unsafe-call",
      ),
    ).toHaveLength(1);
    expect(changedType.messages).toEqual(uncached.messages);
  }, 30_000);

  it("hashes declaration, manifest, TypeScript and root lint inputs deterministically", () => {
    const f = typedLintFixture();
    const declaration = join(f.root, "packages/contracts/dist/index.d.ts");
    const first = typedLintCacheLocation(f.root, [f.pkg]);
    expect(typedLintCacheLocation(f.root, [f.pkg])).toBe(first);
    expect(typedLintCacheLocation(f.root, [])).not.toBe(first);

    writeFileSync(declaration, "export declare function extra(): void;\n");
    const added = typedLintCacheLocation(f.root, [f.pkg]);
    expect(added).not.toBe(first);
    writeFileSync(declaration, "export declare function changed(): void;\n");
    const changed = typedLintCacheLocation(f.root, [f.pkg]);
    expect(changed).not.toBe(added);
    rmSync(declaration);
    const deleted = typedLintCacheLocation(f.root, [f.pkg]);
    expect(deleted).toBe(first);

    const manifest = join(f.root, "packages/contracts/package.json");
    writeFileSync(manifest, '{"name":"@fixture/changed"}');
    const changedManifest = typedLintCacheLocation(f.root, [f.pkg]);
    expect(changedManifest).not.toBe(deleted);
    writeFileSync(join(f.root, "packages/contracts/tsconfig.build.json"), "{}");
    const addedTsconfig = typedLintCacheLocation(f.root, [f.pkg]);
    expect(addedTsconfig).not.toBe(changedManifest);
    writeFileSync(
      join(f.root, "packages/contracts/tsconfig.build.json"),
      '{"compilerOptions":{"strict":true}}',
    );
    const changedTsconfig = typedLintCacheLocation(f.root, [f.pkg]);
    expect(changedTsconfig).not.toBe(addedTsconfig);
    rmSync(join(f.root, "packages/contracts/tsconfig.build.json"));
    expect(typedLintCacheLocation(f.root, [f.pkg])).toBe(changedManifest);
    const rootTsconfig = join(f.root, "tsconfig.json");
    const originalRootTsconfig = readFileSync(rootTsconfig);
    const beforeRootTsconfig = typedLintCacheLocation(f.root, [f.pkg]);
    writeFileSync(
      rootTsconfig,
      `${originalRootTsconfig.toString()}\n// changed\n`,
    );
    const changedRootTsconfig = typedLintCacheLocation(f.root, [f.pkg]);
    expect(changedRootTsconfig).not.toBe(beforeRootTsconfig);
    writeFileSync(rootTsconfig, originalRootTsconfig);
    const beforeRootEslintConfig = typedLintCacheLocation(f.root, [f.pkg]);
    writeFileSync(join(f.root, "eslint.config.mjs"), "// changed config\n");
    const changedRootConfig = typedLintCacheLocation(f.root, [f.pkg]);
    expect(changedRootConfig).not.toBe(beforeRootEslintConfig);
    writeFileSync(join(f.root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    expect(typedLintCacheLocation(f.root, [f.pkg])).not.toBe(changedRootConfig);

    const outside = join(f.root, "outside.d.ts");
    writeFileSync(outside, "export declare function ignored(): void;\n");
    const link = join(f.root, "packages/contracts/dist/linked.d.ts");
    symlinkSync(outside, link);
    const withoutLink = typedLintCacheLocation(f.root, [f.pkg]);
    rmSync(link);
    expect(typedLintCacheLocation(f.root, [f.pkg])).toBe(withoutLink);

    mkdirSync(join(f.root, "packages/contracts/generated"));
    writeFileSync(
      join(f.root, "packages/contracts/generated/linked.d.ts"),
      "export {};\n",
    );
    symlinkSync(
      join(f.root, "packages/contracts/generated"),
      join(f.root, "packages/contracts/generated-link"),
    );
    const withGeneratedDirectory = typedLintCacheLocation(f.root, [f.pkg]);
    rmSync(join(f.root, "packages/contracts/generated-link"));
    expect(typedLintCacheLocation(f.root, [f.pkg])).toBe(
      withGeneratedDirectory,
    );
    mkdirSync(join(f.root, "packages/contracts/node_modules/dependency"), {
      recursive: true,
    });
    writeFileSync(
      join(f.root, "packages/contracts/node_modules/dependency/index.d.ts"),
      "export {};\n",
    );
    expect(typedLintCacheLocation(f.root, [f.pkg])).toBe(
      withGeneratedDirectory,
    );

    const second = {
      ...f.pkg,
      name: "@fixture/other",
      path: "packages/other",
    };
    mkdirSync(join(f.root, second.path), { recursive: true });
    writeFileSync(join(f.root, second.path, "package.json"), "{}");
    writeFileSync(join(f.root, second.path, "index.d.mts"), "export {};\n");
    expect(typedLintCacheLocation(f.root, [f.pkg, second])).toBe(
      typedLintCacheLocation(f.root, [second, f.pkg]),
    );

    const linkedRoot = temporary();
    writeFileSync(
      join(linkedRoot, "package.json"),
      '{"name":"@fixture/external"}',
    );
    writeFileSync(
      join(linkedRoot, "index.d.ts"),
      "export declare function external(): void;\n",
    );
    const linkedPackage = {
      ...f.pkg,
      name: "@fixture/linked",
      path: "packages/linked",
    };
    symlinkSync(linkedRoot, join(f.root, linkedPackage.path));
    const withoutLinkedPackage = typedLintCacheLocation(f.root, [f.pkg]);
    expect(typedLintCacheLocation(f.root, [f.pkg, linkedPackage])).toBe(
      withoutLinkedPackage,
    );
    mkdirSync(join(f.root, "docs"));
    writeFileSync(join(f.root, "docs/readme.md"), "documentation\n");
    const missingPackage = { ...f.pkg, path: "packages/missing" };
    expect(() => typedLintCacheLocation(f.root, [missingPackage])).toThrow(
      /ENOENT/,
    );
    const docsPlan = planChecks(f.root, ["docs/readme.md"], [missingPackage]);
    expect(docsPlan.map((phase) => phase.name)).toEqual([
      "generated",
      "format",
    ]);
  });

  it("shares an anchored development-script allowlist", () => {
    expect(isDevelopmentScript("scripts/development-new.mjs")).toBe(true);
    expect(isDevelopmentScript("scripts/dev-check.mjs")).toBe(true);
    expect(
      isDevelopmentScript("skills/opencodereview/scripts/review-lib.mjs"),
    ).toBe(true);
    expect(
      isDevelopmentScript("skills/opencodereview/tests/portable.test.mjs"),
    ).toBe(true);
    expect(
      isDevelopmentScript("skills/opencodereview/scripts/nested/x.mjs"),
    ).toBe(false);
    expect(isDevelopmentScript("skills/other/scripts/review-lib.mjs")).toBe(
      false,
    );
    expect(isDevelopmentScript("apps/x/scripts/development-new.mjs")).toBe(
      false,
    );
    expect(isDevelopmentScript("scripts/development-sub/new.mjs")).toBe(false);
    expect(isDevelopmentScript("scripts/dev-check-other.mjs")).toBe(false);
  });
  it("retains failure even when inputs change, and records non-Error or verification failures safely", async () => {
    const f = fixture();
    const failed = await devCheck(
      { from: f.range.base, tests: [] },
      {
        root: f.root,
        runner: async (name: string) => {
          writeFileSync(join(f.root, "source.txt"), "failed change");
          return { name, exitCode: 9, elapsedMs: 1, log: "fixture" };
        },
      },
    );
    expect(failed.status).toBe("failed");
    const rejected = await measurePhase("failure", "unused", [], {
      root: f.root,
      runner: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- deliberate hostile rejection regression
        throw "fixture reason";
      },
    });
    expect(rejected).toMatchObject({
      status: "failed",
      error: "fixture reason",
    });
    const missing = await measurePhase("missing", "unused", [], {
      root: f.root,
      runner: vi.fn().mockResolvedValue(undefined),
    });
    expect(missing).toMatchObject({
      status: "failed",
      error: "Phase runner returned no valid exit outcome",
    });
    const invalidated = await measurePhase("verify", "unused", [], {
      root: f.root,
      runner: async (name: string) => {
        symlinkSync(join(f.root, "source.txt"), join(f.root, "source-link"));
        return { name, exitCode: 0, elapsedMs: 1, log: "fixture" };
      },
    });
    expect(invalidated.status).toBe("failed");
    expect("error" in invalidated ? invalidated.error : undefined).toMatch(
      /symbolic/,
    );
  });
  it("detects changed/deleted/untracked source while ignored artifacts do not invalidate evidence", () => {
    const f = fixture(),
      original = fingerprint(f.root);
    mkdirSync(join(f.root, ".lantern-dev"));
    writeFileSync(join(f.root, ".lantern-dev/report.json"), "{}");
    expect(fingerprint(f.root)).toBe(original);
    writeFileSync(join(f.root, "new.txt"), "untracked");
    expect(fingerprint(f.root)).not.toBe(original);
    const context = sliceContext(f.root, f.range.base);
    expect(context.changedFiles).toEqual(["new.txt", "source.txt"]);
    expect(context.dirty).toBe(true);
    expect(context.graph.status).toBe("not_checked");
    expect(context.graph.command.args).toEqual([
      "cli",
      "index_status",
      "--project",
      graphProject,
    ]);
    expect(context.graph.refresh.args).toEqual([
      "cli",
      "index_repository",
      "--repo-path",
      f.root,
    ]);
    expect(context.memory.status).toBe("not_checked");
  });
  it("expands transitive dependents and conservatively selects all packages for shared configuration", () => {
    const packages = [
      { name: "a", path: "packages/a", dependencies: [] },
      { name: "b", path: "packages/b", dependencies: ["a"] },
      { name: "c", path: "packages/c", dependencies: ["b"] },
      { name: "other", path: "packages/other", dependencies: [] },
    ];
    expect(
      (
        affectedPackages(packages, ["packages/a/src/a.ts"]) as {
          name: string;
        }[]
      ).map((p: { name: string }) => p.name),
    ).toEqual(["a", "b", "c"]);
    expect(affectedPackages(packages, ["tsconfig.base.json"])).toHaveLength(4);
    expect(affectedPackages(packages, ["docs/runbook.md"])).toEqual([]);
  });
  it("runs the actual process, retains failure exit codes, and writes owner-only logs", async () => {
    const root = temporary();
    const result = await runPhase(
      "failure",
      process.execPath,
      ["-e", "process.stderr.write('fixture failure');process.exit(9)"],
      { root, directory: root },
    );
    expect(result.exitCode).toBe(9);
    expect(readFileSync(result.log, "utf8")).toBe("fixture failure");
    expect(statSync(result.log).mode & 0o777).toBe(0o600);
  });
  it("stops on a failed iteration phase and never labels cheap checks as acceptance", async () => {
    const f = fixture();
    const result = await devCheck(
      { from: f.range.base, tests: [] },
      {
        root: f.root,
        runner: async (name: string) => ({
          name,
          exitCode: 8,
          elapsedMs: 5,
          log: "failure",
        }),
      },
    );
    expect(result.status).toBe("failed");
    expect(result.acceptance).toBe(false);
    expect(result.phases).toHaveLength(1);
    expect(planChecks(f.root, ["source.txt"], [], [])).toHaveLength(1);
    const measured = await measurePhase("quality", process.execPath, [], {
      root: f.root,
      runner: async (name: string) => ({
        name,
        exitCode: 0,
        elapsedMs: 5,
        log: "passed",
      }),
    });
    expect(measured.status).toBe("passed");
    expect(measured.acceptance).toBe(false);
  });
});
describe("repository-scoped graph and tooling configuration", () => {
  it("refuses symbolic paths escaping the repository", () => {
    const root = temporary(),
      outside = temporary();
    writeFileSync(join(outside, "key.txt"), "fixture");
    symlinkSync(join(outside, "key.txt"), join(root, "link.txt"));
    expect(() =>
      scopedGraphArguments("get_file_outline", { file_path: "link.txt" }, root),
    ).toThrow(/symbolic/);
  });
  it("never labels missing or stale graph coverage as fresh", () => {
    expect(
      assessGraph(
        "indexed_at: 2026-10-03T11:06:51Z",
        "signal: best_effort",
        "2026-10-08T12:00:00Z",
        2,
      ).status,
    ).toBe("stale");
    expect(
      assessGraph("ready", "signal: best_effort", "2026-10-08T12:00:00Z", 2)
        .status,
    ).toBe("unknown");
    expect(
      assessGraph(
        "indexed_at: 2026-10-08T13:00:00Z",
        "signal: best_effort",
        "2026-10-08T12:00:00Z",
        2,
      ).status,
    ).toBe("partial");
    expect(
      assessGraph(
        "indexed_at: 2026-10-03T11:06:51Z",
        "no_recorded_issue metadata_changed",
        "2026-10-08T12:00:00Z",
      ).status,
    ).toBe("stale");
    expect(
      assessGraph("ready", "no_recorded_issue", "2026-10-08T12:00:00Z").status,
    ).toBe("unknown");
    expect(
      assessGraph(
        "indexed_at: 2026-10-08T13:00:00Z",
        "signal: best_effort metadata_match",
        "2026-10-08T12:00:00Z",
      ),
    ).toMatchObject({ status: "best_effort_current", exhaustive: false });
    expect(
      assessGraph(
        "indexed_at: 2026-10-08T13:00:00Z",
        "signal: best_effort parse_partial",
        "2026-10-08T12:00:00Z",
      ).status,
    ).toBe("stale");
  });
  it("rejects writes and cross-repository symbols, paths and projects", () => {
    expect(() => scopedGraphArguments("delete_project", {})).toThrow(
      /read-only/,
    );
    expect(() =>
      scopedGraphArguments("search_graph", { project: "other" }),
    ).toThrow(/Cross-repository/);
    expect(() =>
      scopedGraphArguments("get_code_snippet", {
        qualified_name: "Other.function",
      }),
    ).toThrow(/symbol/);
    expect(() =>
      scopedGraphArguments("check_index_coverage", {
        paths: ["../other/source.ts"],
      }),
    ).toThrow(/path/);
    expect(() =>
      scopedGraphArguments("check_index_coverage", {
        paths: "../other/source.ts",
      }),
    ).toThrow(/arrays/);
    expect(() =>
      scopedGraphArguments("check_index_coverage", { scopes: "../other" }),
    ).toThrow(/arrays/);
    expect(() =>
      scopedGraphArguments("get_file_outline", { file_path: ".env" }),
    ).toThrow(/Credential/);
    expect(
      scopedGraphArguments("search_graph", { name_pattern: "Store" }),
    ).toEqual({ project: graphProject, name_pattern: "Store" });
  });
  it("advertises only read tools and forwards the enforced Lantern project", async () => {
    const calls: unknown[] = [];
    const handlers = bridgeHandlers({
      listTools: async () => ({
        tools: [
          { name: "search_graph", inputSchema: {} },
          { name: "delete_project", inputSchema: {} },
        ],
      }),
      callTool: async (args: unknown) => {
        calls.push(args);
        return { content: [] };
      },
    });
    expect(
      ((await handlers.list()).tools as { name: string }[]).map(
        (tool) => tool.name,
      ),
    ).toEqual(["lantern_search_graph"]);
    await handlers.call({
      name: "lantern_search_graph",
      arguments: { name_pattern: "Store" },
    });
    expect(calls).toEqual([
      {
        name: "search_graph",
        arguments: { project: graphProject, name_pattern: "Store" },
      },
    ]);
  });
  it("preserves credentials, provider/model and unrelated memory settings; changes only the named bank and server", () => {
    const result = configuredDevelopmentTools(
      {
        apiToken: "fixture-secret",
        banks: { unrelated: { autoInject: "reflect" } },
      },
      {
        provider: "configured",
        model: "configured-model",
        providers: { configured: { api_key: "fixture-key" } },
      },
      "/repo",
      "/owner",
    );
    expect(result.ocr.provider).toBe("configured");
    expect(result.ocr.model).toBe("configured-model");
    expect(result.ocr.providers.configured.api_key).toBe("fixture-key");
    expect(result.hindsight.apiToken).toBe("fixture-secret");
    expect(result.hindsight.banks.unrelated).toEqual({ autoInject: "reflect" });
    expect(result.hindsight.banks["coding-agent::lantern"].gitIngest).toBe(
      "full",
    );
    expect(result.ocr.mcp_servers.lantern_graph.tools).not.toContain(
      "index_repository",
    );
    expect(result.ocr.mcp_servers.lantern_dependencies).toEqual({
      command: "node",
      args: [
        "/owner/.opencodereview/mcp-tools/review-mcp-server.mjs",
        "dependencies",
        "/repo",
      ],
      tools: ["lantern_read_dependency_source"],
    });
    expect(result.ocr.mcp_servers.lantern_graph.command).toBe("node");
  });
  it("dry-runs without writes; applying is idempotent with owner-only recoverable backups", () => {
    const home = temporary();
    for (const directory of [".hindsight", ".opencodereview"])
      mkdirSync(join(home, directory));
    const hp = join(home, ".hindsight/coding-agent.json"),
      op = join(home, ".opencodereview/config.json");
    writeFileSync(hp, JSON.stringify({ apiUrl: "http://localhost:8888" }));
    writeFileSync(
      op,
      JSON.stringify({ provider: "configured", model: "configured" }),
    );
    expect(configureTools(home).changed).toHaveLength(2);
    expect(JSON.parse(readFileSync(op, "utf8")).mcp_servers).toBeUndefined();
    expect(configureTools(home, true).providerModelPreserved).toBe(true);
    expect(configureTools(home, true).changed).toEqual([]);
    expect(statSync(`${op}.lantern-development-backup`).mode & 0o777).toBe(
      0o600,
    );
    expect(
      JSON.parse(readFileSync(`${op}.lantern-development-backup`, "utf8")),
    ).toEqual({ provider: "configured", model: "configured" });
  });
});
