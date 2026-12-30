import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fingerprint } from "../development-lib.mjs";
import { createPacketReviewContext } from "../../skills/opencodereview/scripts/review-slice.mjs";
import { validatePacketContext } from "../../skills/opencodereview/scripts/review-packet.mjs";
import { useArtifactDirectory } from "../../skills/opencodereview/scripts/review-lib.mjs";
import {
  cleanupDelegateFixture,
  makeDelegateFixture,
  makeDelegateProof,
  nativeReports,
} from "../../skills/opencodereview/tests/delegate-fixture.mjs";
import {
  parseValidationOptions,
  validateDevelopment,
  usesDatabaseGuard,
  postgresSuites,
  testCounts,
  reviewEvidence,
} from "../development-validation.mjs";

const directories: string[] = [];
afterEach(() => {
  for (const root of directories.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "lantern-validation-test-"));
  directories.push(root);
  mkdirSync(join(root, "packages/sample/test"), { recursive: true });
  mkdirSync(join(root, "apps"));
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  writeFileSync(
    join(root, "packages/sample/test/scoped.integration.test.ts"),
    'import { databaseUrlForTests } from "../../../test-support/database-url.js"; const url = databaseUrlForTests();',
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "source.txt"), "one");
  git("add", ".");
  git("commit", "-qm", "change");
  return { root, git, base, head: git("rev-parse", "HEAD") };
}
const env = {
  DATABASE_URL:
    "postgres://fixture:fixture-secret-canary@127.0.0.1/lantern_test",
};
const databaseLock = async (_url: string, operation: () => Promise<void>) =>
  operation();
function options(base: string, ...args: string[]) {
  return parseValidationOptions([
    "--reason",
    "initial",
    "--from",
    base,
    ...args,
  ]);
}
function phase(
  name: string,
  directory: string,
  code = 0,
  text = " Tests 7 passed\n",
) {
  const log = join(directory, `${name}.log`);
  writeFileSync(log, ` Test Files 1 passed\n${text}`, { mode: 0o600 });
  return { name, elapsedMs: 1, exitCode: code, log };
}
function cleanReview(f: ReturnType<typeof fixture>) {
  const directory = join(f.root, ".lantern-dev", "review-fixture");
  mkdirSync(directory, { recursive: true });
  const item = { item_id: "source", path: "source.txt", fingerprint: "same" };
  writeFileSync(
    join(directory, "ocr.json"),
    JSON.stringify({
      status: "complete",
      session_id: "fixture",
      comments: [],
      manifest: {
        terminal_state: "complete",
        input: { resolved_base: f.base, resolved_head: f.head },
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
        total_tokens: 10,
        input_tokens: 5,
        output_tokens: 5,
        cache_read_tokens: 0,
      },
    }),
  );
  const path = join(directory, "report.json");
  writeFileSync(
    path,
    JSON.stringify({
      kind: "ocr-review",
      range: { base: f.base, head: f.head },
      inputSha256: fingerprint(f.root),
      result: { status: "clean" },
    }),
  );
  return path;
}
type ValidationPhaseReceipt = {
  name: string;
  execution: string;
  elapsedMs: number;
  exitCode: number;
  log: string;
  logSha256: string;
  testCounts: Array<{ passed: number; failed: number; skipped: number }>;
  testFileCounts: number[];
};
type ValidationSuiteReceipt = {
  reportPath: string;
  status: string;
  acceptance: boolean;
  failureStage?: string;
  error?: string;
  phases: ValidationPhaseReceipt[];
  resumedFrom?: { reportPath: string; reportSha256: string };
};
type FailedReviewFixture = {
  report: ValidationSuiteReceipt;
  aggregate: { reportPath: string };
  authorizationPath: string;
  groupPath: string;
  reviewEnv: NodeJS.ProcessEnv;
  previousPath: string | undefined;
  markerPath: string;
};
async function failedFinalReview(
  f: ReturnType<typeof makeDelegateFixture>,
  mutateLogOnResume = false,
): Promise<FailedReviewFixture> {
  useArtifactDirectory(f.root, ".lantern-dev");
  const markerPath = join(f.root, ".lantern-dev/recovery-log-marker");
  if (mutateLogOnResume) {
    const binary = readFileSync(f.ocrBinary, "utf8");
    const hook = `import fs from "node:fs";\nconst marker=${JSON.stringify(markerPath)};\nif(args[0]==="--version"&&fs.existsSync(marker)){const counter=marker+".count";const count=Number(fs.existsSync(counter)?fs.readFileSync(counter,"utf8"):"0")+1;fs.writeFileSync(counter,String(count));if(count>=4)fs.appendFileSync(fs.readFileSync(marker,"utf8"),"changed-during-review");}\n`;
    writeFileSync(
      f.ocrBinary,
      binary.replace(
        "const args=process.argv.slice(2);",
        `const args=process.argv.slice(2);\n${hook}`,
      ),
      { mode: 0o700 },
    );
  }
  const { result, aggregate } = makeDelegateProof(f);
  const ocrPath = join(dirname(f.ocrBinary), "ocr");
  symlinkSync(f.ocrBinary, ocrPath);
  const previousPath = process.env.PATH;
  process.env.PATH = `${dirname(f.ocrBinary)}:${previousPath ?? ""}`;
  const reviewEnv = { ...env, PATH: process.env.PATH };
  const groupPath = join(result.artifactRoot, "group-1.json");
  let report: ValidationSuiteReceipt;
  try {
    report = (await validateDevelopment(
      parseValidationOptions([
        "--reason",
        "final-review-recovery",
        "--from",
        f.base,
        "--review-report",
        aggregate.reportPath,
        "--delegate-authorization",
        result.authorizationPath,
      ]),
      {
        root: f.root,
        env: reviewEnv,
        databaseLock,
        runner: async (name, _command, _args, context) => {
          if (name === "quality") {
            rmSync(ocrPath);
          }
          return phase(String(name), String(context.directory));
        },
      },
    )) as ValidationSuiteReceipt;
  } finally {
    process.env.PATH = previousPath;
    if (!existsSync(ocrPath)) symlinkSync(f.ocrBinary, ocrPath);
  }
  return {
    report,
    aggregate: aggregate as { reportPath: string },
    authorizationPath: result.authorizationPath as string,
    groupPath,
    reviewEnv,
    previousPath,
    markerPath,
  };
}
describe("serialized development validation", () => {
  it("prepares the provider-free delegate request through the Lantern CLI", () => {
    const f = makeDelegateFixture();
    directories.push(f.root);
    const ocrPath = join(dirname(f.ocrBinary), "ocr");
    symlinkSync(f.ocrBinary, ocrPath);
    const cliPath = fileURLToPath(
      new URL("../development-delegate-review.mjs", import.meta.url),
    );
    try {
      const output = execFileSync(
        process.execPath,
        [
          cliPath,
          "prepare",
          "--from",
          f.base,
          "--to",
          f.head,
          "--authorization",
          f.authorizationPath,
          "--background-file",
          f.contextPath,
        ],
        {
          cwd: f.root,
          env: {
            ...process.env,
            PATH: `${dirname(f.ocrBinary)}:${process.env.PATH ?? ""}`,
          },
          encoding: "utf8",
        },
      );
      const result = JSON.parse(output) as {
        requestPath: string;
        selected: number;
        excluded: number;
      };
      const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
      expect(request.kind).toBe("ocr-delegate-request");
      expect(result.selected).toBe(1);
      expect(result.excluded).toBe(1);
      expect(result.requestPath).toContain("/.lantern-dev/delegate-review-");
    } finally {
      cleanupDelegateFixture(f);
      directories.splice(directories.indexOf(f.root), 1);
    }
  });

  it("rejects malformed preparation CLI arguments before creating artifacts", () => {
    const f = makeDelegateFixture();
    directories.push(f.root);
    const cliPath = fileURLToPath(
      new URL("../development-delegate-review.mjs", import.meta.url),
    );
    const baseArgs = [
      "--from",
      f.base,
      "--to",
      f.head,
      "--authorization",
      f.authorizationPath,
      "--ocr-bin",
      f.ocrBinary,
    ];
    const cases = [
      {
        args: [...baseArgs, "--background-file", f.contextPath, "--unknown"],
        expected: "Unsupported preparation option: --unknown",
      },
      {
        args: [
          ...baseArgs,
          "--background-file",
          f.contextPath,
          "--from",
          f.base,
        ],
        expected: "Duplicate option: --from",
      },
      {
        args: [...baseArgs, "--background-file", f.contextPath, "--to"],
        expected: "Missing value for --to",
      },
      {
        args: baseArgs,
        expected: "A separate --background-file is required",
      },
    ];
    try {
      expect(existsSync(join(f.root, ".lantern-dev"))).toBe(false);
      for (const { args, expected } of cases) {
        const result = spawnSync(
          process.execPath,
          [cliPath, "prepare", ...args],
          {
            cwd: f.root,
            env: {
              ...process.env,
              PATH: `${dirname(f.ocrBinary)}:${process.env.PATH ?? ""}`,
            },
            encoding: "utf8",
          },
        );
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(expected);
        expect(existsSync(join(f.root, ".lantern-dev"))).toBe(false);
      }
    } finally {
      cleanupDelegateFixture(f);
      directories.splice(directories.indexOf(f.root), 1);
    }
  });

  it("refuses missing authorization or non-aggregate delegate evidence before phases", async () => {
    const f = makeDelegateFixture();
    directories.push(f.root);
    useArtifactDirectory(f.root, ".lantern-dev");
    const { result, aggregate } = makeDelegateProof(f);
    const groupPath = join(result.artifactRoot, "group-1.json");
    let phaseRuns = 0;
    const run = async (...args: string[]) =>
      validateDevelopment(options(f.base, "--phase", "quality", ...args), {
        root: f.root,
        env,
        databaseLock,
        runner: async (name, _command, _args, context) => {
          phaseRuns += 1;
          return phase(String(name), String(context.directory));
        },
      });
    try {
      const authorizationPath = String(result.authorizationPath);
      const cases: Array<{ args: string[]; expected: RegExp }> = [
        {
          args: ["--delegate-authorization", authorizationPath],
          expected: /--delegate-authorization requires --review-report/,
        },
        {
          args: ["--review-report", aggregate.reportPath],
          expected: /requires a separately supplied --delegate-authorization/,
        },
        {
          args: [
            "--review-report",
            result.requestPath,
            "--delegate-authorization",
            authorizationPath,
          ],
          expected: /not aggregate review evidence/,
        },
        {
          args: [
            "--review-report",
            groupPath,
            "--delegate-authorization",
            authorizationPath,
          ],
          expected: /not aggregate review evidence/,
        },
      ];
      for (const testCase of cases) {
        const output = await run(...testCase.args);
        expect(output.status).toBe("failed");
        expect(output.error).toMatch(testCase.expected);
        expect(output.phases).toHaveLength(0);
      }
      expect(phaseRuns).toBe(0);
    } finally {
      cleanupDelegateFixture(f);
      directories.splice(directories.indexOf(f.root), 1);
    }
  });

  // These cases launch multiple real Git and CLI processes under coverage.
  it("routes separately authorized delegate proof through all canonical gates", async () => {
    const f = makeDelegateFixture();
    directories.push(f.root);
    useArtifactDirectory(f.root, ".lantern-dev");
    const { result, aggregate } = makeDelegateProof(f);
    const ocrPath = join(dirname(f.ocrBinary), "ocr");
    symlinkSync(f.ocrBinary, ocrPath);
    const previousPath = process.env.PATH;
    process.env.PATH = `${dirname(f.ocrBinary)}:${previousPath ?? ""}`;
    try {
      const output = await validateDevelopment(
        parseValidationOptions([
          "--reason",
          "delegate-review",
          "--from",
          f.base,
          "--review-report",
          aggregate.reportPath,
          "--delegate-authorization",
          result.authorizationPath,
        ]),
        {
          root: f.root,
          env,
          databaseLock,
          runner: async (name, _command, _args, context) =>
            phase(String(name), String(context.directory)),
        },
      );
      expect(output.status).toBe("passed");
      expect(output.acceptance).toBe(true);
      expect(output.review.lane).toBe("ocr-delegate-luna");
      expect(output.review.nativeAcceptance).toBe(false);
      expect(output.review.evidenceSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(
        reviewEvidence(
          f.root,
          aggregate.reportPath,
          { base: f.base, head: f.head },
          f.inputSha256,
          relative(f.root, String(result.authorizationPath)),
        ).status,
      ).toBe("clean");
      const nativeReport = nativeReports(f)[0];
      const acceptedNativePath = join(
        f.root,
        ".lantern-dev/native/report.json",
      );
      mkdirSync(dirname(acceptedNativePath), { recursive: true });
      writeFileSync(acceptedNativePath, readFileSync(nativeReport.path), {
        mode: 0o600,
      });
      expect(() =>
        reviewEvidence(
          f.root,
          acceptedNativePath,
          { base: f.base, head: f.head },
          f.inputSha256,
          result.authorizationPath,
        ),
      ).toThrow(/Clean review evidence/);
    } finally {
      process.env.PATH = previousPath;
      cleanupDelegateFixture(f);
      directories.splice(directories.indexOf(f.root), 1);
    }
  }, 60_000);

  it("rechecks the same delegate proof digest after every canonical gate", async () => {
    const f = makeDelegateFixture();
    directories.push(f.root);
    useArtifactDirectory(f.root, ".lantern-dev");
    const { result, aggregate } = makeDelegateProof(f);
    const ocrPath = join(dirname(f.ocrBinary), "ocr");
    symlinkSync(f.ocrBinary, ocrPath);
    const previousPath = process.env.PATH;
    process.env.PATH = `${dirname(f.ocrBinary)}:${previousPath ?? ""}`;
    try {
      const output = await validateDevelopment(
        parseValidationOptions([
          "--reason",
          "delegate-review",
          "--from",
          f.base,
          "--review-report",
          aggregate.reportPath,
          "--delegate-authorization",
          result.authorizationPath,
        ]),
        {
          root: f.root,
          env,
          databaseLock,
          runner: async (name, _command, _args, context) => {
            if (name === "build") {
              const path = join(result.artifactRoot, "group-1.json");
              const group = JSON.parse(readFileSync(path, "utf8"));
              group.agentId = "changed-after-validation-start";
              writeFileSync(path, JSON.stringify(group), { mode: 0o600 });
            }
            return phase(String(name), String(context.directory));
          },
        },
      );
      expect(output.status).toBe("failed");
      expect(output.acceptance).toBe(false);
      expect(output.error).toMatch(/Delegate group artifact hash changed/);
    } finally {
      process.env.PATH = previousPath;
      cleanupDelegateFixture(f);
      directories.splice(directories.indexOf(f.root), 1);
    }
  }, 60_000);

  it("requires an intact packet bound to context for new review evidence", () => {
    const f = fixture();
    const reportPath = cleanReview(f);
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const payload = {
      version: 1,
      range: { base: f.base, head: f.head },
      paths: [],
      hunks: [],
      changedSymbols: [],
      testCandidates: [],
      lexicalReferences: [],
      omissions: {},
    };
    const sha256 = createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
    report.schemaVersion = 2;
    report.reviewPacket = { payload, sha256 };
    report.reviewContext = createPacketReviewContext("", report.reviewPacket);
    writeFileSync(reportPath, JSON.stringify(report));
    expect(
      reviewEvidence(
        f.root,
        reportPath,
        { base: f.base, head: f.head },
        fingerprint(f.root),
      ).status,
    ).toBe("clean");
    report.reviewContext.background = String(
      report.reviewContext.background,
    ).replace(
      "Review the committed tracked source range.",
      "Edited review guidance.",
    );
    expect(() => {
      validatePacketContext(report.reviewPacket, report.reviewContext);
    }).not.toThrow();
    writeFileSync(reportPath, JSON.stringify(report));
    expect(() =>
      reviewEvidence(
        f.root,
        reportPath,
        { base: f.base, head: f.head },
        fingerprint(f.root),
      ),
    ).toThrow(/context/);
    report.reviewContext = {
      background: `packet ${sha256}`,
      sha256: createHash("sha256").update(`packet ${sha256}`).digest("hex"),
    };
    writeFileSync(reportPath, JSON.stringify(report));
    expect(() =>
      reviewEvidence(
        f.root,
        reportPath,
        { base: f.base, head: f.head },
        fingerprint(f.root),
      ),
    ).toThrow(/context/);
    delete report.reviewPacket;
    writeFileSync(reportPath, JSON.stringify(report));
    expect(() =>
      reviewEvidence(
        f.root,
        reportPath,
        { base: f.base, head: f.head },
        fingerprint(f.root),
      ),
    ).toThrow(/packet/);
    report.reviewPacket = { payload, sha256: "0".repeat(64) };
    writeFileSync(reportPath, JSON.stringify(report));
    expect(() =>
      reviewEvidence(
        f.root,
        reportPath,
        { base: f.base, head: f.head },
        fingerprint(f.root),
      ),
    ).toThrow(/packet/);
  });

  it.each(["passed", "failed", "stale"])(
    "preserves the %s outcome's diagnostics when owned lock cleanup fails",
    async (outcome) => {
      const f = fixture(),
        review = cleanReview(f);
      const result = await validateDevelopment(
        options(f.base, "--review-report", review),
        {
          root: f.root,
          env,
          databaseLock,
          removeLock: () => {
            throw new Error("lock cleanup failed");
          },
          runner: async (
            name: string,
            _command: string,
            _args: string[],
            context: { directory: string },
          ) => {
            if (outcome === "failed")
              throw new Error("primary validation fault");
            if (outcome === "stale")
              writeFileSync(join(f.root, "source.txt"), "changed");
            return phase(name, context.directory);
          },
        },
      );
      expect(result.status).toBe(outcome === "stale" ? "stale" : "failed");
      expect(result.acceptance).toBe(false);
      expect(result.cleanupError).toBe("lock cleanup failed");
      expect(result.error).toBe(
        outcome === "failed"
          ? "primary validation fault"
          : "lock cleanup failed",
      );
      expect(JSON.parse(readFileSync(result.reportPath, "utf8"))).toMatchObject(
        {
          status: result.status,
          error: result.error,
          cleanupError: result.cleanupError,
        },
      );
      expect(
        JSON.parse(
          readFileSync(
            join(f.root, ".lantern-dev/validation.lock/owner.json"),
            "utf8",
          ),
        ).head,
      ).toBe(f.head);
    },
  );
  it("requires non-secret reasons and orders unique phases build first", () => {
    expect(() =>
      parseValidationOptions([
        "--reason",
        "initial",
        "--from",
        "HEAD",
        "--from",
        "HEAD~1",
      ]),
    ).toThrow(/Duplicate/);
    expect(() => parseValidationOptions([])).toThrow(/reason/);
    expect(() => parseValidationOptions(["--reason", "secret=value"])).toThrow(
      /reason/,
    );
    expect(() =>
      parseValidationOptions([
        "--reason",
        "initial",
        "--phase",
        "postgres",
        "--phase",
        "postgres",
      ]),
    ).toThrow(/unique/);
    expect(() =>
      parseValidationOptions(["--reason", "initial", "--provider", "other"]),
    ).toThrow(/Use/);
    expect(
      options("HEAD", "--phase", "quality", "--phase", "build").phases,
    ).toEqual(["build", "quality"]);
    expect(() =>
      options(
        "HEAD",
        "--resume-final-check",
        "original.json",
        "--phase",
        "build",
        "--phase",
        "postgres",
        "--phase",
        "quality",
      ),
    ).toThrow(/cannot be combined/);
  });
  it("discovers actual guard imports/calls, not comments or strings", () => {
    expect(
      usesDatabaseGuard(
        'import * as db from "../../test-support/database-url.js"; const url = db.databaseUrlForTests();',
      ),
    ).toBe(true);
    expect(
      usesDatabaseGuard(
        'import {databaseUrlForTests as guarded} from "../../../test-support/database-url.js"; guarded();',
      ),
    ).toBe(true);
    expect(
      usesDatabaseGuard(
        '// databaseUrlForTests()\nconst s = "databaseUrlForTests()";',
      ),
    ).toBe(false);
    const f = fixture();
    expect(postgresSuites(f.root)).toEqual([
      "packages/sample/test/scoped.integration.test.ts",
    ]);
  });
  it("retains each test summary rather than confusing VCR with full tests", () => {
    expect(
      testCounts(
        " Tests 23 passed\n Test Files 15 passed\n Tests 100 passed | 2 failed | 5 skipped\n",
      ),
    ).toEqual([
      { passed: 23, failed: 0, skipped: 0 },
      { passed: 100, failed: 2, skipped: 5 },
    ]);
  });
  it("runs sequentially with isolated environments and exact reviewed input acceptance", async () => {
    const f = fixture(),
      review = cleanReview(f),
      calls: string[] = [];
    let active = false;
    const result = await validateDevelopment(
      options(f.base, "--review-report", review),
      {
        root: f.root,
        env: {
          ...env,
          LANTERN_INTEGRATION_TESTS: "1",
          PAYLOAD_DATABASE_URL: "postgres://production",
          LANTERN_DATABASE_URL: "postgres://production",
        },
        databaseLock,
        runner: async (
          name: string,
          command: string,
          args: string[],
          context: { directory: string; env: NodeJS.ProcessEnv },
        ) => {
          expect(active).toBe(false);
          active = true;
          calls.push(name);
          if (name === "build")
            expect(context.env.PAYLOAD_DATABASE_URL).toBe(env.DATABASE_URL);
          if (name === "postgres") {
            expect(command).toBe("./node_modules/.bin/vitest");
            expect(args).toContain("--no-file-parallelism");
            expect(args).toContain("--maxWorkers=1");
            expect(context.env.DATABASE_URL).toBe(env.DATABASE_URL);
          }
          if (name === "quality") {
            expect(context.env.DATABASE_URL).toBeUndefined();
            expect(context.env.LANTERN_INTEGRATION_TESTS).toBeUndefined();
            expect(context.env.PAYLOAD_DATABASE_URL).toBeUndefined();
          }
          await Promise.resolve();
          active = false;
          return phase(name, context.directory);
        },
      },
    );
    expect(calls).toEqual(["build", "postgres", "quality"]);
    expect(result).toMatchObject({ status: "passed", acceptance: true });
    expect(
      JSON.parse(readFileSync(result.reportPath, "utf8")).phases,
    ).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain("fixture-secret-canary");
  });
  it("does not grant acceptance to focused phases or missing OCR", async () => {
    const f = fixture();
    const result = await validateDevelopment(
      options(f.base, "--phase", "quality"),
      {
        root: f.root,
        env: {},
        databaseLock: async () => {
          throw new Error("must not connect");
        },
        runner: async (
          name: string,
          _command: string,
          _args: string[],
          context: { directory: string },
        ) => phase(name, context.directory),
      },
    );
    expect(result).toMatchObject({
      status: "passed",
      acceptance: false,
      review: { status: "not_supplied" },
    });
  });
  it.each([
    "missing-summary",
    "failed-count",
    "process-failure",
    "source-change",
    "omitted-suite",
    "skipped-case",
  ])("fails closed on %s and stops later phases", async (mode) => {
    const f = fixture();
    let calls = 0;
    const result = await validateDevelopment(options(f.base), {
      root: f.root,
      env,
      databaseLock,
      runner: async (
        name: string,
        _command: string,
        _args: string[],
        context: { directory: string },
      ) => {
        calls++;
        if (name === "build") return phase(name, context.directory);
        if (mode === "source-change")
          writeFileSync(join(f.root, "source.txt"), "changed");
        const result = phase(
          name,
          context.directory,
          mode === "process-failure" ? 9 : 0,
          mode === "missing-summary"
            ? "nothing"
            : mode === "failed-count"
              ? " Tests 1 passed | 1 failed\n"
              : mode === "skipped-case"
                ? " Tests 1 passed | 1 skipped\n"
                : " Tests 1 passed\n",
        );
        if (mode === "omitted-suite")
          writeFileSync(result.log, " Test Files 0 passed\n Tests 1 passed\n");
        return result;
      },
    });
    expect(result.status).toBe(mode === "source-change" ? "stale" : "failed");
    expect(result.acceptance).toBe(false);
    expect(calls).toBe(2);
  });
  it("refuses a non-test database without dispatch or leaking its URL", async () => {
    const f = fixture();
    const result = await validateDevelopment(options(f.base), {
      root: f.root,
      env: { DATABASE_URL: "postgres://user:secret@localhost/production" },
      runner: async () => {
        throw new Error("must not execute");
      },
      databaseLock,
    });
    expect(result.status).toBe("failed");
    expect(result.phases).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("secret");
  });
  it("rejects stale wrapper and incomplete raw OCR evidence", async () => {
    const f = fixture(),
      path = cleanReview(f);
    const rawPath = join(path, "..", "ocr.json");
    const raw = JSON.parse(readFileSync(rawPath, "utf8"));
    raw.tool_calls.failure = 1;
    writeFileSync(rawPath, JSON.stringify(raw));
    const result = await validateDevelopment(
      options(f.base, "--review-report", path),
      { root: f.root, env, databaseLock },
    );
    expect(result).toMatchObject({
      status: "failed",
      acceptance: false,
      phases: [],
    });
    expect(result.error).toMatch(/Raw OCR/);
  });
  it("refuses overlapping runners without removing the owner's lock", async () => {
    const f = fixture();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = validateDevelopment(options(f.base, "--phase", "quality"), {
      root: f.root,
      env: {},
      runner: async (
        name: string,
        _command: string,
        _args: string[],
        context: { directory: string },
      ) => {
        started();
        await waiting;
        return phase(name, context.directory);
      },
    });
    await entered;
    const second = await validateDevelopment(
      options(f.base, "--phase", "quality"),
      { root: f.root, env: {} },
    );
    expect(second.status).toBe("failed");
    expect(
      JSON.parse(
        readFileSync(
          join(f.root, ".lantern-dev/validation.lock/owner.json"),
          "utf8",
        ),
      ).head,
    ).toBe(f.head);
    release();
    expect((await first).status).toBe("passed");
  });
  it("links reruns to previous evidence without reusing a successful phase", async () => {
    const f = fixture(),
      runner = async (
        name: string,
        _command: string,
        _args: string[],
        context: { directory: string },
      ) => phase(name, context.directory);
    const first = await validateDevelopment(
      options(f.base, "--phase", "quality"),
      { root: f.root, env: {}, runner },
    );
    const second = await validateDevelopment(
      parseValidationOptions([
        "--reason",
        "fixture-repair",
        "--from",
        f.base,
        "--phase",
        "quality",
        "--previous",
        first.reportPath,
      ]),
      { root: f.root, env: {}, runner },
    );
    expect(second.previous).toMatchObject({
      reason: "initial",
      status: "passed",
    });
    expect(second.phases).toHaveLength(1);
  });
  // Recovery tests repeatedly start Git and the review CLI under coverage.
  it("recovers only final strict review verification without dispatching phases again", async () => {
    const f = makeDelegateFixture();
    directories.push(f.root);
    const pathBefore = process.env.PATH;
    try {
      const {
        report: original,
        aggregate,
        authorizationPath,
        reviewEnv,
        previousPath,
      } = await failedFinalReview(f);
      process.env.PATH = `${dirname(f.ocrBinary)}:${previousPath ?? ""}`;
      expect(original.failureStage, original.error).toBe("final-review");
      expect(original.phases.map((phase) => phase.execution)).toEqual([
        "executed",
        "executed",
        "executed",
      ]);
      const originalBytes = readFileSync(original.reportPath);
      let runnerCalls = 0;
      let lockCalls = 0;
      const recovered = (await validateDevelopment(
        options(
          f.base,
          "--review-report",
          aggregate.reportPath,
          "--delegate-authorization",
          authorizationPath,
          "--resume-final-check",
          original.reportPath,
        ),
        {
          root: f.root,
          env: reviewEnv,
          databaseLock: async () => {
            lockCalls++;
            throw new Error("must not acquire PostgreSQL lock");
          },
          runner: async () => {
            runnerCalls++;
            throw new Error("must not dispatch phases");
          },
        },
      )) as ValidationSuiteReceipt;
      expect(runnerCalls).toBe(0);
      expect(lockCalls).toBe(0);
      expect(readFileSync(original.reportPath)).toEqual(originalBytes);
      expect(recovered).toMatchObject({
        status: "passed",
        acceptance: true,
        resumedFrom: { reportPath: original.reportPath },
      });
      expect(recovered.resumedFrom?.reportSha256).toMatch(/^[a-f0-9]{64}$/);
      for (const [index, phase] of original.phases.entries()) {
        expect(recovered.phases[index]).toMatchObject({
          execution: "reused",
          sourceElapsedMs: phase.elapsedMs,
          elapsedMs: 0,
          executionElapsedMs: 0,
          logSha256: phase.logSha256,
          testCounts: phase.testCounts,
          testFileCounts: phase.testFileCounts,
        });
      }
    } finally {
      process.env.PATH = pathBefore;
      cleanupDelegateFixture(f);
      directories.splice(directories.indexOf(f.root), 1);
    }
  }, 60_000);
  it("rechecks reused logs after current review verification", async () => {
    const f = makeDelegateFixture();
    directories.push(f.root);
    const pathBefore = process.env.PATH;
    try {
      const {
        report: original,
        aggregate,
        authorizationPath,
        reviewEnv,
        previousPath,
        markerPath,
      } = await failedFinalReview(f, true);
      process.env.PATH = `${dirname(f.ocrBinary)}:${previousPath ?? ""}`;
      writeFileSync(markerPath, original.phases[0].log);
      const originalBytes = readFileSync(original.reportPath);
      let runnerCalls = 0;
      let lockCalls = 0;
      const recovered = (await validateDevelopment(
        options(
          f.base,
          "--review-report",
          aggregate.reportPath,
          "--delegate-authorization",
          authorizationPath,
          "--resume-final-check",
          original.reportPath,
        ),
        {
          root: f.root,
          env: reviewEnv,
          databaseLock: async () => {
            lockCalls++;
            throw new Error("must not acquire PostgreSQL lock");
          },
          runner: async () => {
            runnerCalls++;
            throw new Error("must not dispatch phases");
          },
        },
      )) as ValidationSuiteReceipt;
      expect(recovered.status).toBe("failed");
      expect(recovered.acceptance).toBe(false);
      expect(recovered.error).toMatch(/phase log changed/);
      expect(runnerCalls).toBe(0);
      expect(lockCalls).toBe(0);
      expect(readFileSync(original.reportPath)).toEqual(originalBytes);
    } finally {
      process.env.PATH = pathBefore;
      cleanupDelegateFixture(f);
      directories.splice(directories.indexOf(f.root), 1);
    }
  }, 60_000);
  it("refuses changed recovery inputs and tampered phase evidence before any dispatch", async () => {
    const f = makeDelegateFixture();
    directories.push(f.root);
    const pathBefore = process.env.PATH;
    try {
      const {
        report: original,
        aggregate,
        authorizationPath,
        reviewEnv,
        previousPath,
        groupPath,
      } = await failedFinalReview(f);
      process.env.PATH = `${dirname(f.ocrBinary)}:${previousPath ?? ""}`;
      const sourcePath = join(f.root, "src/app.mjs");
      const sourceBytes = readFileSync(sourcePath);
      const logPath = original.phases[0].log;
      const logBytes = readFileSync(logPath);
      const reportBytes = readFileSync(original.reportPath);
      const baseArgs: string[] = [
        "--review-report",
        aggregate.reportPath,
        "--delegate-authorization",
        authorizationPath,
        "--resume-final-check",
        original.reportPath,
      ];
      const attempt = async (
        extraEnv: NodeJS.ProcessEnv = reviewEnv,
        from: string = f.base,
      ): Promise<ValidationSuiteReceipt> => {
        let calls = 0;
        const result = (await validateDevelopment(options(from, ...baseArgs), {
          root: f.root,
          env: extraEnv,
          databaseLock: async () => {
            calls++;
            throw new Error("must not lock");
          },
          runner: async () => {
            calls++;
            throw new Error("must not run phases");
          },
        })) as ValidationSuiteReceipt;
        expect(result.status).toBe("failed");
        expect(result.acceptance).toBe(false);
        expect(calls).toBe(0);
        return result;
      };
      expect(
        (await attempt({ ...reviewEnv, RECOVERY_CANARY: "changed" })).error,
      ).toMatch(/not eligible/);
      await attempt(reviewEnv, f.head).then((result) =>
        expect(result.error).toMatch(/review|range|eligible/i),
      );
      writeFileSync(sourcePath, "changed source");
      expect((await attempt()).error).toMatch(/eligible|clean committed/);
      writeFileSync(sourcePath, sourceBytes);
      writeFileSync(
        logPath,
        Buffer.concat([logBytes, Buffer.from("tampered")]),
      );
      expect((await attempt()).error).toMatch(/hash/);
      writeFileSync(logPath, logBytes);
      rmSync(logPath);
      expect((await attempt()).error).toMatch(/ENOENT|not exist/i);
      writeFileSync(logPath, logBytes);
      rmSync(logPath);
      symlinkSync(aggregate.reportPath, logPath);
      expect((await attempt()).error).toMatch(/symlink/);
      rmSync(logPath);
      writeFileSync(logPath, logBytes);
      const groupBytes = readFileSync(groupPath);
      writeFileSync(groupPath, Buffer.concat([groupBytes, Buffer.from(" ")]));
      expect((await attempt()).error).toMatch(/hash|changed|artifact/i);
      writeFileSync(groupPath, groupBytes);
      const altered = JSON.parse(reportBytes.toString("utf8"));
      altered.phases[0].partial = true;
      writeFileSync(original.reportPath, JSON.stringify(altered));
      expect((await attempt()).error).toMatch(/eligible/);
      writeFileSync(original.reportPath, reportBytes);
      type MutableReceipt = {
        schemaVersion: number;
        cleanupError?: string;
        range: { head: string };
        integrity: {
          nodeVersion: string;
          platform: string;
          arch: string;
          root: string;
          sourceFingerprint: string;
        };
        phases: Array<{
          testCounts: Array<{ failed: number; skipped: number }>;
          range: { base: string; head: string };
          inputSha256: string;
          partial?: boolean;
        }>;
      };
      for (const mutate of [
        (value: MutableReceipt) => {
          value.schemaVersion = 1;
        },
        (value: MutableReceipt) => {
          value.cleanupError = "failed cleanup";
        },
        (value: MutableReceipt) => {
          value.range.head = f.base;
        },
        (value: MutableReceipt) => {
          value.integrity.nodeVersion = "changed-node";
        },
        (value: MutableReceipt) => {
          value.integrity.platform = "changed-platform";
        },
        (value: MutableReceipt) => {
          value.integrity.arch = "changed-arch";
        },
        (value: MutableReceipt) => {
          value.integrity.root = "/different-root";
        },
        (value: MutableReceipt) => {
          value.integrity.sourceFingerprint = "0".repeat(64);
        },
        (value: MutableReceipt) => {
          value.phases[1].testCounts[0].failed = 1;
        },
        (value: MutableReceipt) => {
          value.phases[1].testCounts[0].skipped = 1;
        },
        (value: MutableReceipt) => {
          value.phases[0].range.base = f.head;
        },
        (value: MutableReceipt) => {
          value.phases[1].range.head = f.base;
        },
        (value: MutableReceipt) => {
          value.phases[2].inputSha256 = "0".repeat(64);
        },
      ]) {
        const value = JSON.parse(
          reportBytes.toString("utf8"),
        ) as MutableReceipt;
        mutate(value);
        writeFileSync(original.reportPath, JSON.stringify(value));
        expect((await attempt()).error).toMatch(/not eligible/);
        writeFileSync(original.reportPath, reportBytes);
      }
      const toolBytes = readFileSync(f.ocrBinary);
      writeFileSync(
        f.ocrBinary,
        Buffer.concat([toolBytes, Buffer.from("\n// changed")]),
        { mode: 0o700 },
      );
      expect((await attempt()).error).toMatch(/OCR binary|not eligible/);
      writeFileSync(f.ocrBinary, toolBytes, { mode: 0o700 });
      const recursive = JSON.parse(reportBytes.toString("utf8"));
      recursive.resumedFrom = { reportPath: original.reportPath };
      writeFileSync(original.reportPath, JSON.stringify(recursive));
      expect((await attempt()).error).toMatch(/eligible|reused/);
    } finally {
      process.env.PATH = pathBefore;
      cleanupDelegateFixture(f);
      directories.splice(directories.indexOf(f.root), 1);
    }
  }, 180_000);
});
