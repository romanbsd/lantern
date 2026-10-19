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
  });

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
  });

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
});
