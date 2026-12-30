import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fingerprint } from "../development-lib.mjs";
import {
  admitTaskReceipt,
  parseBatchOptions,
  readBatchStatus,
  validateBatch,
} from "../development-batch.mjs";

const roots: string[] = [];
type TestLedger = {
  startedAt: string | null;
  tasks: { risk: string }[];
  history: unknown[];
};
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "lantern-batch-test-"));
  roots.push(root);
  mkdirSync(join(root, ".lantern-dev"), { recursive: true });
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  writeFileSync(join(root, "source.txt"), "initial\n");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("add", ".");
  git("commit", "-qm", "baseline");
  return { root, git, baseline: git("rev-parse", "HEAD") };
}

function commitTask(f: ReturnType<typeof fixture>, task: string) {
  const base = f.git("rev-parse", "HEAD");
  writeFileSync(join(f.root, "source.txt"), `${task}\n`);
  f.git("add", "source.txt");
  f.git("commit", "-qm", task);
  const head = f.git("rev-parse", "HEAD");
  const receiptPath = join(f.root, ".lantern-dev", `${task}.json`);
  writeFileSync(receiptPath, JSON.stringify({ task }));
  return {
    receiptPath,
    receipt: {
      schemaVersion: 1,
      kind: "task-verification",
      taskId: task,
      root: f.root,
      range: { base, head },
      inputSha256: fingerprint(f.root),
      status: "passed",
      acceptance: false,
      risk: "routine" as const,
      reviewed: true,
      completedAt: "2026-10-20T10:00:00.000Z",
      changedPaths: ["source.txt"],
      sourceFiles: [{ path: "source.txt", sha256: "a".repeat(64) }],
      phases: [{ name: "focused", elapsedMs: 10, exitCode: 0 }],
    },
  };
}

function verifier(receipt: object) {
  return async () => receipt;
}

async function admit(
  f: ReturnType<typeof fixture>,
  task: string,
  risk: "routine" | "high" = "routine",
  clock: () => Date = () => new Date("2026-10-19T10:00:00.000Z"),
) {
  const item = commitTask(f, task);
  const receipt = { ...item.receipt, risk };
  await admitTaskReceipt({
    root: f.root,
    receiptPath: item.receiptPath,
    verifyTaskReceipt: verifier(receipt),
    clock,
  });
}

describe("development batch ledger", () => {
  it("admits a receipt using the documented CLI option mapping", async () => {
    const f = fixture();
    const item = commitTask(f, "cli-task");
    const options = parseBatchOptions(["admit", "--receipt", item.receiptPath]);
    await admitTaskReceipt({
      ...options,
      root: f.root,
      verifyTaskReceipt: verifier(item.receipt),
    });
    const status = await readBatchStatus({ root: f.root });
    expect(status.tasks).toMatchObject([
      {
        taskId: "cli-task",
        receiptPath: item.receiptPath,
        head: item.receipt.range.head,
      },
    ]);
    expect(status.status).toBe("open");
    expect(status.due).toBe(false);
  });

  it("propagates final-check recovery and keeps failed recovery batches blocked", async () => {
    const f = fixture();
    await admit(f, "task-recovery");
    const parsed = parseBatchOptions([
      "validate",
      "--from",
      f.baseline,
      "--review-report",
      "review.json",
      "--reason",
      "final-review-recovery",
      "--resume-final-check",
      "original.json",
    ]);
    expect(parsed).toHaveProperty("resumeFinalCheck", "original.json");
    const reportPath = join(f.root, ".lantern-dev", "failed-recovery.json");
    const blocked = await validateBatch({
      root: f.root,
      ...parsed,
      runner: async (options) => {
        expect(options.resumeFinalCheck).toBe("original.json");
        const report = {
          schemaVersion: 2,
          kind: "validation-suite",
          status: "failed",
          acceptance: false,
          range: { base: f.baseline, head: f.git("rev-parse", "HEAD") },
          inputSha256: fingerprint(f.root),
          reportPath,
        };
        writeFileSync(reportPath, JSON.stringify(report));
        return report;
      },
    });
    expect(blocked.status).toBe("blocked");
    expect(blocked.tasks).toHaveLength(1);
    expect(blocked.baseline).toBe(f.baseline);
    expect(blocked.history).toEqual([]);
  });
  it("routes the real CLI receipt through the clean-source guard before any ledger write", () => {
    const f = fixture();
    mkdirSync(join(f.root, "scripts"));
    for (const name of ["development-batch.mjs", "development-lib.mjs"]) {
      writeFileSync(
        join(f.root, "scripts", name),
        readFileSync(new URL(`../${name}`, import.meta.url)),
      );
    }
    f.git("add", "scripts");
    f.git("commit", "-qm", "CLI fixture");
    writeFileSync(
      join(f.root, "source.txt"),
      "deliberately uncommitted source\n",
    );
    expect(f.git("status", "--porcelain")).toBe("M source.txt");
    const receiptPath = join(f.root, ".lantern-dev", "invalid-receipt.json");
    writeFileSync(receiptPath, JSON.stringify({ kind: "not-a-task-receipt" }), {
      mode: 0o600,
    });
    const result = spawnSync(
      process.execPath,
      [
        realpathSync(join(f.root, "scripts", "development-batch.mjs")),
        "admit",
        "--receipt",
        receiptPath,
      ],
      { cwd: f.root, encoding: "utf8" },
    );
    expect("error" in result ? result.error : undefined).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      "Task receipts can only be admitted from a clean checkout",
    );
    expect(
      existsSync(join(f.root, ".lantern-dev", "development-batch.json")),
    ).toBe(false);
  });

  it("keeps missing and duplicate receipt options invalid", () => {
    expect(() => parseBatchOptions(["admit"])).toThrow("requires --receipt");
    expect(() => parseBatchOptions(["admit", "--receipt"])).toThrow(
      "Missing value",
    );
    expect(() =>
      parseBatchOptions(["admit", "--receipt", "a", "--receipt", "b"]),
    ).toThrow("Duplicate option");
  });

  it("admits ten sequential receipts, then blocks the eleventh until full validation", async () => {
    const f = fixture();
    for (let i = 1; i <= 10; i++) await admit(f, `task-${String(i)}`);
    const status = await readBatchStatus({ root: f.root });
    expect(status.tasks).toHaveLength(10);
    expect(status.due).toBe(true);
    expect(status.dueReason).toBe("task-count");
    await expect(
      admitTaskReceipt({
        root: f.root,
        receiptPath: join(f.root, ".lantern-dev", "blocked.json"),
        verifyTaskReceipt: async () => {
          throw new Error("due check should run before receipt verification");
        },
      }),
    ).rejects.toThrow("validate before admitting");
    const reportPath = join(f.root, ".lantern-dev", "full-report.json");
    const reset = await validateBatch({
      root: f.root,
      from: f.baseline,
      reviewReport: "unused-in-injected-runner",
      reason: "routine",
      runner: async () => {
        const report = {
          status: "passed",
          acceptance: true,
          reportPath,
          range: { base: f.baseline, head: f.git("rev-parse", "HEAD") },
          inputSha256: fingerprint(f.root),
        };
        writeFileSync(reportPath, JSON.stringify(report));
        return report;
      },
      clock: () => new Date("2026-10-20T10:00:00.000Z"),
    });
    expect(reset.baseline).toBe(f.git("rev-parse", "HEAD"));
    expect(reset.tasks).toEqual([]);
    expect(reset.history).toHaveLength(1);
    expect(reset.validation?.acceptance).toBe(true);
    expect(reset.due).toBe(false);
  }, 15000);

  it("makes a high-risk admission immediately due and preserves the batch", async () => {
    const f = fixture();
    await admit(f, "urgent", "high");
    const status = await readBatchStatus({ root: f.root });
    expect(status.due).toBe(true);
    expect(status.dueReason).toBe("high-risk");
    await expect(admit(f, "next")).rejects.toThrow("high-risk");
  });

  it("marks an open batch due after 24 hours from its first admission", async () => {
    const f = fixture();
    await admit(f, "task-1");
    const status = await readBatchStatus({
      root: f.root,
      clock: () => new Date("2026-10-20T10:00:00.000Z"),
    });
    expect(status.due).toBe(true);
    expect(status.dueReason).toBe("age");
  });

  it("rejects stale heads, duplicate task IDs, invalid evidence, and source drift", async () => {
    const f = fixture();
    const item = commitTask(f, "first");
    await admitTaskReceipt({
      root: f.root,
      receiptPath: item.receiptPath,
      verifyTaskReceipt: verifier(item.receipt),
    });
    const duplicate = await commitTask(f, "second");
    const sameTask = { ...duplicate.receipt, taskId: "first" };
    await expect(
      admitTaskReceipt({
        root: f.root,
        receiptPath: duplicate.receiptPath,
        verifyTaskReceipt: verifier(sameTask),
      }),
    ).rejects.toThrow("already admitted");
    await admitTaskReceipt({
      root: f.root,
      receiptPath: duplicate.receiptPath,
      verifyTaskReceipt: verifier({ ...duplicate.receipt, taskId: "new-id" }),
    });
    await expect(
      admitTaskReceipt({
        root: f.root,
        receiptPath: duplicate.receiptPath,
        verifyTaskReceipt: verifier({
          ...duplicate.receipt,
          taskId: "another-id",
        }),
      }),
    ).rejects.toThrow("head was already admitted");
    const bad = { ...duplicate.receipt, status: "failed" };
    await expect(
      admitTaskReceipt({
        root: f.root,
        receiptPath: duplicate.receiptPath,
        verifyTaskReceipt: verifier(bad),
      }),
    ).rejects.toThrow("missing required passed evidence");
    const third = commitTask(f, "third");
    const drift = { ...third.receipt, inputSha256: "0".repeat(64) };
    await expect(
      admitTaskReceipt({
        root: f.root,
        receiptPath: third.receiptPath,
        verifyTaskReceipt: verifier(drift),
      }),
    ).rejects.toThrow("fingerprint");
  });

  it("blocks a failed full validation and only resets after acceptance", async () => {
    const f = fixture();
    await admit(f, "task-1");
    const reportPath = join(f.root, ".lantern-dev", "failed-report.json");
    const blocked = await validateBatch({
      root: f.root,
      from: f.baseline,
      reviewReport: "review.json",
      reason: "review-fixes",
      runner: async () => {
        const report = {
          status: "failed",
          acceptance: false,
          reportPath,
          range: { base: f.baseline, head: f.git("rev-parse", "HEAD") },
          inputSha256: fingerprint(f.root),
        };
        writeFileSync(reportPath, JSON.stringify(report));
        return report;
      },
    });
    expect(blocked.status).toBe("blocked");
    expect(blocked.tasks).toHaveLength(1);
    expect(blocked.dueReason).toBe("blocked");
    await expect(
      admit(f, "task-2", "routine", () => new Date()),
    ).rejects.toThrow("blocked");
  });

  it("bootstraps an initial full validation from an explicit ancestor", async () => {
    const f = fixture();
    writeFileSync(join(f.root, "source.txt"), "untracked task change\n");
    f.git("add", "source.txt");
    f.git("commit", "-qm", "work before first batch");
    const head = f.git("rev-parse", "HEAD");
    const reportPath = join(f.root, ".lantern-dev", "bootstrap-report.json");
    const result = await validateBatch({
      root: f.root,
      from: f.baseline,
      reviewReport: "review.json",
      reason: "initial",
      runner: async () => {
        const report = {
          status: "passed",
          acceptance: true,
          reportPath,
          range: { base: f.baseline, head },
          inputSha256: fingerprint(f.root),
        };
        writeFileSync(reportPath, JSON.stringify(report));
        return report;
      },
    });
    expect(result.baseline).toBe(head);
    expect(result.history[0].baseline).toBe(f.baseline);
    expect(result.history[0].head).toBe(head);
    expect(result.validation?.acceptance).toBe(true);
  });

  it("retries a failed batch after a descendant fix commit and rejects a reset", async () => {
    const f = fixture();
    await admit(f, "task-1");
    const admittedHead = f.git("rev-parse", "HEAD");
    const failedReportPath = join(f.root, ".lantern-dev", "failed.json");
    const failed = await validateBatch({
      root: f.root,
      from: f.baseline,
      reviewReport: "review.json",
      reason: "initial",
      runner: async () => {
        const report = {
          status: "failed",
          acceptance: false,
          reportPath: failedReportPath,
          range: { base: f.baseline, head: admittedHead },
          inputSha256: fingerprint(f.root),
        };
        writeFileSync(failedReportPath, JSON.stringify(report));
        return report;
      },
    });
    expect(failed.status).toBe("blocked");

    f.git("reset", "--hard", f.baseline);
    await expect(
      validateBatch({
        root: f.root,
        from: f.baseline,
        reviewReport: "review.json",
        reason: "review-fixes",
        runner: async () => {
          throw new Error("diverged lineage should be rejected before runner");
        },
      }),
    ).rejects.toThrow("diverges from the last admitted task receipt");

    f.git("reset", "--hard", admittedHead);
    writeFileSync(join(f.root, "source.txt"), "validated fix commit\n");
    f.git("add", "source.txt");
    f.git("commit", "-qm", "fix batch findings");
    const fixedHead = f.git("rev-parse", "HEAD");
    const passedReportPath = join(f.root, ".lantern-dev", "passed.json");
    const passed = await validateBatch({
      root: f.root,
      from: f.baseline,
      reviewReport: "updated-review.json",
      reason: "review-fixes",
      runner: async () => {
        const report = {
          status: "passed",
          acceptance: true,
          reportPath: passedReportPath,
          range: { base: f.baseline, head: fixedHead },
          inputSha256: fingerprint(f.root),
        };
        writeFileSync(passedReportPath, JSON.stringify(report));
        return report;
      },
    });
    expect(passed.baseline).toBe(fixedHead);
    expect(passed.history).toHaveLength(1);
    expect(passed.history[0].head).toBe(fixedHead);
    expect(passed.tasks).toEqual([]);
  });

  it("fails closed on malformed batch timestamps, tasks, and history", async () => {
    const f = fixture();
    await admit(f, "task-1");
    const statePath = join(f.root, ".lantern-dev", "development-batch.json");
    const original = JSON.parse(readFileSync(statePath, "utf8")) as TestLedger;
    for (const mutate of [
      (ledger: TestLedger) => {
        ledger.startedAt = "not-a-date";
      },
      (ledger: TestLedger) => {
        ledger.startedAt = "2099-01-01T00:00:00.000Z";
      },
      (ledger: TestLedger) => {
        ledger.tasks[0]!.risk = "unknown";
      },
      (ledger: TestLedger) => {
        ledger.history.push({ baseline: "bad" });
      },
    ]) {
      const corrupted = structuredClone(original);
      mutate(corrupted);
      writeFileSync(statePath, JSON.stringify(corrupted));
      await expect(readBatchStatus({ root: f.root })).rejects.toThrow(
        "Batch ledger is malformed",
      );
    }
  });

  it("requires the canonical baseline and leaves status as non-accepting evidence", async () => {
    const f = fixture();
    const status = await readBatchStatus({ root: f.root });
    expect(status.status).toBe("open");
    expect(status.validation).toBeNull();
    await expect(
      validateBatch({
        root: f.root,
        from: "0".repeat(40),
        reviewReport: "review.json",
        reason: "initial",
        runner: async () => ({ status: "passed", acceptance: true }),
      }),
    ).rejects.toThrow("existing full commit");
    const lock = join(f.root, ".lantern-dev", "development-batch.json.lock");
    mkdirSync(lock);
    try {
      await expect(admit(f, "locked")).rejects.toThrow("locked");
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
    expect(
      existsSync(join(f.root, ".lantern-dev", "development-batch.json")),
    ).toBe(false);
  });

  it("blocks the batch when source changes during the canonical validation call", async () => {
    const f = fixture();
    await admit(f, "task-1");
    await expect(
      validateBatch({
        root: f.root,
        from: f.baseline,
        reviewReport: "review.json",
        reason: "review-fixes",
        runner: async () => {
          writeFileSync(join(f.root, "source.txt"), "mutated during gate\n");
          return { status: "passed", acceptance: true };
        },
      }),
    ).rejects.toThrow("Source changed during batch validation");
    const status = await readBatchStatus({ root: f.root });
    expect(status.status).toBe("blocked");
    expect(status.validation?.status).toBe("stale");
  });

  it("persists a blocked state when the authoritative runner throws", async () => {
    const f = fixture();
    await admit(f, "task-1");
    await expect(
      validateBatch({
        root: f.root,
        from: f.baseline,
        reviewReport: "review.json",
        reason: "review-fixes",
        runner: async () => {
          throw new Error("runner failed");
        },
      }),
    ).rejects.toThrow("Full batch validation failed");
    const status = await readBatchStatus({ root: f.root });
    expect(status.status).toBe("blocked");
    expect(status.validation?.status).toBe("failed");
    expect(status.dueReason).toBe("blocked");
  });
});
