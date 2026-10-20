import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  realpathSync,
  readdirSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { execFileSync, spawn } from "node:child_process";
import { dispatchWithAllowance as dispatchWithAllowanceCore } from "../scripts/review-allowance.mjs";
import { noNativeReviewSlotForAllowanceTests } from "../scripts/native-review-slot.mjs";
import { validatedCoverageCount } from "../scripts/review-allowance.mjs";
import { runPhase } from "../scripts/review-lib.mjs";
import { parseReviewOptions } from "../scripts/review-slice.mjs";

const dispatchWithAllowance = (options) =>
  dispatchWithAllowanceCore({
    ...options,
    nativeReviewSlot:
      options.nativeReviewSlot ?? noNativeReviewSlotForAllowanceTests,
  });

function repository() {
  const base = mkdtempSync(join(tmpdir(), "ocr-allowance-"));
  const root = join(base, "main");
  mkdirSync(root);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "Fixture");
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  writeFileSync(join(root, "source.js"), "export const value = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const head = git("rev-parse", "HEAD");
  writeFileSync(join(root, "source.js"), "export const value = 2;\n");
  git("add", ".");
  git("commit", "-qm", "change");
  mkdirSync(join(root, ".lantern-dev"));
  return { base, root, head, git };
}

function raw({ tokens = 10, completed = 1, failed = [], waived = [] } = {}) {
  const items = Array.from({ length: Math.max(completed, 1) }, (_, index) => ({
    item_id: `source-${index}`,
    path: `source-${index}.js`,
    fingerprint: `fixed-${index}`,
  }));
  return {
    summary: { total_tokens: tokens },
    tool_calls: { failure: 0 },
    manifest: {
      input: { resolved_base: "a", resolved_head: "b" },
      coverage: {
        selected: items,
        completed: items.slice(0, completed),
        reused: [],
        failed,
        waived,
      },
    },
  };
}

function report() {
  return {
    inputSha256: "source-fingerprint",
    range: { base: "a", head: "b" },
    reviewContext: { sha256: "context" },
  };
}

test("allowance tests preserve an explicit trusted slot dependency", async () => {
  const f = repository();
  try {
    const requestedPath = join(f.root, ".lantern-dev", "review-allowance.json");
    let slotCalls = 0;
    let runnerCalls = 0;
    await assert.rejects(
      dispatchWithAllowance({
        root: f.root,
        requestedPath,
        limits: { tokens: 100 },
        report: report(),
        identity: "full",
        selectedCount: 1,
        budget: 100,
        args: [
          "review",
          "--max-tokens-budget",
          "100",
          "--output",
          join(f.root, ".lantern-dev", "native.json"),
        ],
        runner: async () => {
          runnerCalls += 1;
        },
        nativeReviewSlot: async (options) => {
          slotCalls += 1;
          assert.equal(typeof options.sourceCheck, "function");
          assert.equal(typeof options.run, "function");
          throw new Error("trusted slot refused before dispatch");
        },
      }),
      /trusted slot refused before dispatch/,
    );
    assert.equal(slotCalls, 1);
    assert.equal(runnerCalls, 0);
    assert.equal(existsSync(requestedPath), false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("invalid dispatch configuration refuses before queueing for the native slot", async () => {
  const f = repository();
  const requestedPath = join(
    f.root,
    ".lantern-dev",
    "preflight-allowance.json",
  );
  let slotCalls = 0;
  let runnerCalls = 0;
  const common = {
    root: f.root,
    requestedPath,
    limits: { tokens: 100 },
    report: report(),
    identity: "preflight",
    selectedCount: 1,
    budget: 10,
    args: nativeArgs(f.root),
    runner: async () => {
      runnerCalls += 1;
    },
    nativeReviewSlot: async () => {
      slotCalls += 1;
      throw new Error("slot must not be acquired for invalid arguments");
    },
  };
  try {
    for (const [invalid, expectedError] of [
      [{ report: undefined }, /source fingerprint and base\/head range/],
      [
        { report: { ...report(), range: { base: "base" } } },
        /source fingerprint and base\/head range/,
      ],
      [
        { budget: Number.NaN },
        /Review dispatch budget must be a positive integer/,
      ],
      [
        { args: [...nativeArgs(f.root), "--output", "duplicate.json"] },
        /exactly one --output/,
      ],
      [
        {
          args: [
            "review",
            "--max-tokens-budget",
            "10",
            "--output",
            join(f.root, ".lantern-dev", "preflight-allowance.json"),
          ],
        },
        /cannot overwrite allowance bookkeeping/,
      ],
    ]) {
      await assert.rejects(
        dispatchWithAllowance({ ...common, ...invalid }),
        expectedError,
      );
    }
    assert.equal(slotCalls, 0);
    assert.equal(runnerCalls, 0);
    assert.equal(existsSync(requestedPath), false);
    assert.equal(existsSync(`${requestedPath}.lock`), false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("review options reject duplicate valued flags with otherwise valid values", () => {
  const duplicateCases = [
    ["--from", "other"],
    ["--to", "HEAD", "--to", "other"],
    ["--resume", "one.json", "--resume", "two.json"],
    ["--background-file", "one.md", "--background-file", "two.md"],
    ["--budget", "100", "--budget", "200"],
    ["--allowance", "one.json", "--allowance", "two.json"],
    ["--task-budget", "1000", "--task-budget", "2000"],
    ["--task-minutes", "5", "--task-minutes", "10"],
  ];
  for (const options of duplicateCases) {
    assert.throws(
      () => parseReviewOptions(["--from", "base", ...options]),
      /Duplicate option:/,
      options.join(" "),
    );
  }
});

async function dispatch(
  f,
  {
    budget = 100,
    taskBudget = 500,
    coverage = 1,
    previousCoverage = coverage,
    selectedCount = Math.max(coverage, 1),
    tokens = 10,
    runner,
    identity = "full",
  } = {},
) {
  const output = join(f.root, ".lantern-dev", "native.json");
  const args = [
    "review",
    "--max-tokens-budget",
    String(budget),
    "--output",
    output,
  ];
  const run =
    runner ??
    (async (_name, _command, argv, options) => {
      assert.equal(options.timeoutMs > 0, true);
      writeFileSync(
        argv[argv.indexOf("--output") + 1],
        JSON.stringify(raw({ tokens, completed: coverage })),
      );
      return { exitCode: 0, log: "fixture.log" };
    });
  return dispatchWithAllowance({
    root: f.root,
    requestedPath: join(f.root, ".lantern-dev", "review-allowance.json"),
    limits: { tokens: taskBudget },
    report: report(),
    identity,
    previousCoverage,
    selectedCount,
    budget,
    args,
    runner: run,
    directory: join(f.root, ".lantern-dev"),
  });
}

test("allowance clamps native tokens, charges native totals once, and blocks no-progress replay", async () => {
  const f = repository();
  try {
    const first = await dispatch(f, {
      taskBudget: 25,
      budget: 100,
      coverage: 0,
      tokens: 10,
    });
    assert.equal(first.effectiveBudget, 25);
    const second = await dispatch(f, {
      taskBudget: 25,
      budget: 100,
      coverage: 0,
      tokens: 10,
    });
    assert.equal(second.effectiveBudget, 15);
    await assert.rejects(
      dispatch(f, { taskBudget: 25, budget: 100, coverage: 0 }),
      /no completed or reused coverage progress/,
    );
    const state = JSON.parse(readFileSync(first.allowancePath, "utf8"));
    assert.equal(state.spent.tokens, 20);
    assert.equal(state.limits.activeMs, 20 * 60_000);
    const replanned = await dispatch(f, {
      taskBudget: 25,
      budget: 100,
      coverage: 1,
      tokens: 5,
      identity: "different-group",
    });
    assert.equal(replanned.effectiveBudget, 5);
    assert.equal(
      JSON.parse(readFileSync(first.allowancePath, "utf8")).spent.tokens,
      25,
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("progress baseline advances only with validated unique coverage", async () => {
  const f = repository();
  try {
    await dispatch(f, {
      identity: "advances",
      coverage: 1,
      previousCoverage: 0,
    });
    await dispatch(f, {
      identity: "advances",
      coverage: 2,
      previousCoverage: 1,
    });
    await dispatch(f, {
      identity: "advances",
      coverage: 2,
      previousCoverage: 2,
      runner: async (_name, _command, argv, options) => {
        assert.ok(options.timeoutMs > 0);
        const result = raw({
          completed: 2,
          failed: [{ item_id: "remaining" }],
        });
        writeFileSync(
          argv[argv.indexOf("--output") + 1],
          JSON.stringify(result),
        );
        return { exitCode: 124, log: "fixture.log" };
      },
    });
    await assert.rejects(
      dispatch(f, {
        identity: "advances",
        coverage: 2,
        previousCoverage: 2,
      }),
      /no completed or reused coverage progress/,
    );
    assert.equal(
      validatedCoverageCount(raw({ completed: 2 }), undefined, report().range),
      2,
    );
    const invalid = raw({ completed: 2 });
    invalid.manifest.coverage.completed[1] =
      invalid.manifest.coverage.completed[0];
    assert.equal(validatedCoverageCount(invalid, undefined, report().range), 0);
    const failedTool = raw({ completed: 2 });
    failedTool.tool_calls.failure = 1;
    assert.equal(
      validatedCoverageCount(failedTool, undefined, report().range),
      0,
    );
    const stale = raw({ completed: 2 });
    stale.manifest.input.resolved_head = "stale-head";
    assert.equal(validatedCoverageCount(stale, undefined, report().range), 0);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("elapsed time uses the monotonic clock and records beyond the remaining cap", async () => {
  const f = repository();
  try {
    let clock = 0;
    const path = join(f.root, ".lantern-dev", "clock.json");
    const output = join(f.root, ".lantern-dev", "clock-native.json");
    const result = await dispatchWithAllowance({
      root: f.root,
      requestedPath: path,
      limits: { tokens: 10, activeMs: 100 },
      report: report(),
      identity: "clock",
      budget: 10,
      args: ["review", "--max-tokens-budget", "10", "--output", output],
      runner: async (_name, _command, args) => {
        clock += 120;
        writeFileSync(
          args[args.indexOf("--output") + 1],
          JSON.stringify({
            ...raw({ tokens: 100 }),
            summary: { total_tokens: 100, cache_read_tokens: 60 },
          }),
        );
        return { exitCode: 124, timedOut: true };
      },
      directory: join(f.root, ".lantern-dev"),
      now: () => 50,
      monotonicNow: () => clock,
    });
    assert.equal(result.remainingTokens, 0);
    assert.equal(result.remainingMs, 0);
    const state = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(state.spent.tokens, 100);
    assert.equal(state.spent.activeMs, 120);
    await assert.rejects(
      dispatchWithAllowance({
        root: f.root,
        requestedPath: path,
        report: report(),
        identity: "clock",
        budget: 10,
        args: nativeArgs(f.root),
        runner: async () => ({ exitCode: 0 }),
        directory: join(f.root, ".lantern-dev"),
      }),
      /exhausted/,
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("allowance rejects corrupt state, symlinks, and another repository", async () => {
  const f = repository();
  const foreign = repository();
  try {
    const corrupt = join(f.root, ".lantern-dev", "corrupt.json");
    writeFileSync(corrupt, "{");
    await assert.rejects(
      dispatchWithAllowance({
        root: f.root,
        requestedPath: corrupt,
        report: report(),
        identity: "bad",
        budget: 10,
        args: nativeArgs(f.root),
        runner: async () => ({ exitCode: 0 }),
        directory: join(f.root, ".lantern-dev"),
      }),
      /corrupt/,
    );
    const target = join(f.root, ".lantern-dev", "target.json");
    writeFileSync(target, "{}");
    const symlink = join(f.root, ".lantern-dev", "link.json");
    await import("node:fs").then(({ symlinkSync }) =>
      symlinkSync(target, symlink),
    );
    await assert.rejects(
      dispatchWithAllowance({
        root: f.root,
        requestedPath: symlink,
        report: report(),
        identity: "link",
        budget: 10,
        args: nativeArgs(f.root),
        runner: async () => ({ exitCode: 0 }),
        directory: join(f.root, ".lantern-dev"),
      }),
      /symlink/,
    );
    await assert.rejects(
      dispatchWithAllowance({
        root: foreign.root,
        requestedPath: target,
        report: report(),
        identity: "foreign",
        budget: 10,
        args: nativeArgs(foreign.root),
        runner: async () => ({ exitCode: 0 }),
        directory: join(foreign.root, ".lantern-dev"),
      }),
      /ignored worktree/,
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
    rmSync(foreign.base, { recursive: true, force: true });
  }
});

test("dispatches sharing one allowance serialize before either provider call", async () => {
  const f = repository();
  try {
    let markStarted;
    let releaseRunner;
    const started = new Promise((resolve) => {
      markStarted = resolve;
    });
    const held = new Promise((resolve) => {
      releaseRunner = resolve;
    });
    const first = dispatch(f, {
      runner: async (_name, _command, args) => {
        markStarted();
        await held;
        writeFileSync(
          args[args.indexOf("--output") + 1],
          JSON.stringify(raw()),
        );
        return { exitCode: 0 };
      },
    });
    await started;
    await assert.rejects(dispatch(f), /locked/);
    releaseRunner();
    await first;
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("unknown usage charges the reservation and an interrupted call stays pending", async () => {
  const f = repository();
  try {
    let argsSeen;
    const first = await dispatch(f, {
      taskBudget: 40,
      budget: 40,
      coverage: 1,
      runner: async (_name, _command, args) => {
        argsSeen = args;
        return { exitCode: 1, log: "missing" };
      },
    });
    assert.equal(first.effectiveBudget, 40);
    assert.equal(
      JSON.parse(readFileSync(first.allowancePath, "utf8")).spent.tokens,
      40,
    );
    assert.equal(argsSeen[argsSeen.indexOf("--max-tokens-budget") + 1], "40");
    await assert.rejects(
      dispatch(f, { taskBudget: 40, budget: 100 }),
      /exhausted/,
    );

    const g = repository();
    const path = join(g.root, ".lantern-dev", "review-allowance.json");
    await assert.rejects(
      dispatchWithAllowance({
        root: g.root,
        requestedPath: path,
        limits: { tokens: 100 },
        report: report(),
        identity: "crash",
        budget: 10,
        args: [
          "review",
          "--max-tokens-budget",
          "10",
          "--output",
          join(g.root, ".lantern-dev", "missing.json"),
        ],
        runner: async () => {
          throw new Error("simulated interruption");
        },
        directory: join(g.root, ".lantern-dev"),
      }),
      /simulated interruption/,
    );
    await assert.rejects(
      dispatchWithAllowance({
        root: g.root,
        requestedPath: path,
        report: report(),
        identity: "crash",
        budget: 10,
        args: nativeArgs(g.root),
        runner: async () => ({ exitCode: 0 }),
        directory: join(g.root, ".lantern-dev"),
      }),
      /unsettled pending reservation/,
    );
    rmSync(g.base, { recursive: true, force: true });
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("direct allowance calls reject invalid ceilings before provider dispatch", async () => {
  const f = repository();
  let calls = 0;
  const common = {
    root: f.root,
    requestedPath: join(f.root, ".lantern-dev", "invalid-limits.json"),
    report: report(),
    identity: "invalid-limits",
    budget: 10,
    args: nativeArgs(f.root),
    runner: async () => {
      calls += 1;
      return { exitCode: 0 };
    },
  };
  try {
    await assert.rejects(
      dispatchWithAllowance({ ...common, budget: Number.NaN }),
      /positive integer/,
    );
    await assert.rejects(
      dispatchWithAllowance({
        ...common,
        limits: { activeMs: 1441 * 60_000 },
      }),
      /1440 minutes/,
    );
    assert.equal(calls, 0);
    assert.equal(existsSync(common.requestedPath), false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("explicit allowance can be shared from another worktree of the same repository", async () => {
  const f = repository();
  const second = join(f.base, "second");
  try {
    f.git("worktree", "add", "-qb", "second", second, f.head);
    mkdirSync(join(second, ".lantern-dev"));
    const path = join(f.root, ".lantern-dev", "shared.json");
    const output = join(second, ".lantern-dev", "native.json");
    const args = ["review", "--max-tokens-budget", "100", "--output", output];
    const first = await dispatchWithAllowance({
      root: second,
      requestedPath: path,
      limits: { tokens: 100 },
      report: report(),
      identity: "group-a",
      budget: 100,
      args,
      runner: async () => {
        writeFileSync(output, JSON.stringify(raw()));
        return { exitCode: 0 };
      },
      directory: join(second, ".lantern-dev"),
    });
    assert.equal(
      first.allowancePath,
      join(realpathSync(dirname(path)), "shared.json"),
    );
    assert.equal(JSON.parse(readFileSync(path, "utf8")).spent.tokens, 10);
    await assert.rejects(
      dispatchWithAllowance({
        root: f.root,
        requestedPath: path,
        limits: { tokens: 99 },
        report: report(),
        identity: "group-b",
        budget: 10,
        args,
        runner: async () => ({ exitCode: 0 }),
        directory: join(f.root, ".lantern-dev"),
      }),
      /conflict/,
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

function nativeArgs(root) {
  return [
    "review",
    "--max-tokens-budget",
    "10",
    "--output",
    join(root, ".lantern-dev", "native.json"),
  ];
}

async function waitForReady(file) {
  const deadline = Date.now() + 5_000;
  while (!existsSync(file) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(
    existsSync(file),
    true,
    "Child must be running before cancellation",
  );
}

function heartbeatSource(ready, heartbeat) {
  return `const fs=require('node:fs');process.on('SIGTERM',()=>{});fs.writeFileSync(${JSON.stringify(heartbeat)},'started');fs.writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>fs.writeFileSync(${JSON.stringify(heartbeat)},String(Date.now())),25);`;
}

async function assertHeartbeatStopped(file) {
  const final = readFileSync(file, "utf8");
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(
    readFileSync(file, "utf8"),
    final,
    "Descendant must stop writing after cleanup",
  );
}

test(
  "production deadline kills an ignoring descendant after its parent exits on TERM",
  { skip: process.platform === "win32" },
  async () => {
    const f = repository();
    const ready = join(f.base, "ready");
    const heartbeat = join(f.base, "heartbeat");
    try {
      const source = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(heartbeatSource(ready, heartbeat))}],{stdio:'ignore'});setTimeout(()=>{},10000);`;
      const result = await runPhase(
        "deadline",
        process.execPath,
        ["-e", source],
        {
          root: f.root,
          directory: join(f.root, ".lantern-dev"),
          timeoutMs: 1_500,
        },
      );
      assert.equal(result.timedOut, true);
      assert.equal(result.exitCode, 124);
      assert.equal(
        existsSync(ready),
        true,
        "Deadline test must actually start its descendant",
      );
      await assertHeartbeatStopped(heartbeat);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "protected process group cleanup runs when the invoking process gets SIGTERM",
  { skip: process.platform === "win32" },
  async () => {
    const f = repository();
    const ready = join(f.base, "cancel-ready");
    const heartbeat = join(f.base, "cancel-heartbeat");
    const libUrl = new URL("../scripts/review-lib.mjs", import.meta.url).href;
    const source = `import {runPhase} from ${JSON.stringify(libUrl)};const r=await runPhase('cancel',process.execPath,['-e',${JSON.stringify(heartbeatSource(ready, heartbeat))}],{root:${JSON.stringify(f.root)},directory:${JSON.stringify(join(f.root, ".lantern-dev"))},timeoutMs:10000});process.exitCode=r.exitCode===143?1:0;`;
    let parent;
    try {
      parent = spawn(process.execPath, ["--input-type=module", "-e", source], {
        stdio: "ignore",
      });
      const exited = new Promise((resolve) => parent.once("exit", resolve));
      await waitForReady(ready);
      parent.kill("SIGTERM");
      assert.equal(await exited, 1);
      await assertHeartbeatStopped(heartbeat);
    } finally {
      parent?.kill("SIGKILL");
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "a repeated termination signal forces process-group cleanup immediately",
  { skip: process.platform === "win32" },
  async () => {
    const f = repository();
    const ready = join(f.base, "repeat-ready");
    const firstSignal = join(f.base, "repeat-first-signal");
    const heartbeat = join(f.base, "repeat-heartbeat");
    const libUrl = new URL("../scripts/review-lib.mjs", import.meta.url).href;
    const source = `import fs from 'node:fs';import {runPhase} from ${JSON.stringify(libUrl)};const r=await runPhase('repeat',process.execPath,['-e',${JSON.stringify(heartbeatSource(ready, heartbeat))}],{root:${JSON.stringify(f.root)},directory:${JSON.stringify(join(f.root, ".lantern-dev"))},timeoutMs:10000,signalProcessTree:(child,signal)=>{if(signal==='SIGTERM')fs.writeFileSync(${JSON.stringify(firstSignal)},'received');process.kill(-child.pid,signal)}});process.exitCode=r.exitCode===143?1:0;`;
    let parent;
    try {
      parent = spawn(process.execPath, ["--input-type=module", "-e", source], {
        stdio: "ignore",
      });
      const exited = new Promise((resolve) => parent.once("exit", resolve));
      await waitForReady(ready);
      parent.kill("SIGTERM");
      await waitForReady(firstSignal);
      const started = Date.now();
      parent.kill("SIGTERM");
      assert.equal(await exited, 1);
      assert.ok(
        Date.now() - started < 200,
        "second signal must escalate promptly",
      );
      await assertHeartbeatStopped(heartbeat);
    } finally {
      parent?.kill("SIGKILL");
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "process-tree signal failures reject the phase after forced cleanup",
  { skip: process.platform === "win32" },
  async () => {
    const f = repository();
    const ready = join(f.base, "signal-error-ready");
    const heartbeat = join(f.base, "signal-error-heartbeat");
    const libUrl = new URL("../scripts/review-lib.mjs", import.meta.url).href;
    const source = `import {runPhase} from ${JSON.stringify(libUrl)};await runPhase('signal-error',process.execPath,['-e',${JSON.stringify(heartbeatSource(ready, heartbeat))}],{root:${JSON.stringify(f.root)},directory:${JSON.stringify(join(f.root, ".lantern-dev"))},timeoutMs:10000,signalProcessTree:(child,signal)=>{if(signal==='SIGTERM')throw Object.assign(new Error('injected signal failure'),{code:'EPERM'});process.kill(-child.pid,signal)}});`;
    let parent;
    try {
      parent = spawn(process.execPath, ["--input-type=module", "-e", source], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      parent.stderr.setEncoding("utf8");
      parent.stderr.on("data", (chunk) => (stderr += chunk));
      const exited = new Promise((resolve) => parent.once("exit", resolve));
      await waitForReady(ready);
      parent.kill("SIGTERM");
      assert.equal(await exited, 1);
      assert.match(stderr, /injected signal failure/);
      await assertHeartbeatStopped(heartbeat);
    } finally {
      parent?.kill("SIGKILL");
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "double process-tree signal failure rejects bounded dispatch and preserves pending allowance",
  { skip: process.platform === "win32" },
  async () => {
    const f = repository();
    const ready = join(f.base, "double-failure-ready");
    const heartbeat = join(f.base, "double-failure-heartbeat");
    const pidFile = join(f.base, "double-failure-pid");
    const resultFile = join(f.base, "double-failure-result.json");
    const allowance = join(
      f.root,
      ".lantern-dev",
      "double-failure-allowance.json",
    );
    const libUrl = new URL("../scripts/review-lib.mjs", import.meta.url).href;
    const allowanceUrl = new URL(
      "../scripts/review-allowance.mjs",
      import.meta.url,
    ).href;
    const source = `import fs from 'node:fs';import {runPhase} from ${JSON.stringify(libUrl)};import {dispatchWithAllowance} from ${JSON.stringify(allowanceUrl)};const root=${JSON.stringify(f.root)},directory=${JSON.stringify(join(f.root, ".lantern-dev"))},allowance=${JSON.stringify(allowance)},output=${JSON.stringify(join(f.root, ".lantern-dev", "double-failure-native.json"))};let calls=0,ownedPid,errorText,retryText,rejectionElapsedMs;const request={root,requestedPath:allowance,limits:{tokens:100,activeMs:10000},report:{inputSha256:'source',range:{base:'base',head:'head'},reviewContext:{sha256:'context'}},identity:'full',selectedCount:1,budget:100,args:['review','--max-tokens-budget','100','--output',output],directory,nativeReviewSlot:(options)=>options.run({onSpawn(){},onCleanupConfirmed(){}})};const runner=async (_name,_command,args,options)=>{calls++;const phase=runPhase('double-failure',process.execPath,['-e',${JSON.stringify(heartbeatSource(ready, heartbeat))}],{...options,signalProcessTree:(child,signal)=>{ownedPid=child.pid;fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));throw Object.assign(new Error('injected '+signal+' failure'),{code:'EPERM'})}});for(let attempt=0;attempt<200&&!fs.existsSync(${JSON.stringify(ready)});attempt++)await new Promise(resolve=>setTimeout(resolve,10));if(!fs.existsSync(${JSON.stringify(ready)}))throw new Error('owned child failed to become ready');process.emit('SIGTERM');const started=Date.now();try{return await phase}catch(error){rejectionElapsedMs=Date.now()-started;throw error}};try{await dispatchWithAllowance({...request,runner})}catch(error){errorText=error.message}try{await dispatchWithAllowance({...request,runner:async()=>{calls++;throw new Error('must not redispatch')}})}catch(error){retryText=error.message}const state=JSON.parse(fs.readFileSync(allowance,'utf8'));fs.writeFileSync(${JSON.stringify(resultFile)},JSON.stringify({calls,ownedPid,errorText,retryText,rejectionElapsedMs,pending:state.pending}));`;
    let wrapper;
    try {
      wrapper = spawn(process.execPath, ["--input-type=module", "-e", source], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      wrapper.stderr.setEncoding("utf8");
      wrapper.stderr.on("data", (chunk) => (stderr += chunk));
      const exited = new Promise((resolve) => wrapper.once("exit", resolve));
      const watchdog = setTimeout(() => wrapper.kill("SIGKILL"), 5_000);
      assert.equal(await exited, 0, stderr);
      clearTimeout(watchdog);
      const result = JSON.parse(readFileSync(resultFile, "utf8"));
      assert.equal(result.calls, 1, "pending retry must not dispatch again");
      assert.ok(
        result.rejectionElapsedMs < 1_500,
        "double signal failure must reject before the cleanup grace ends",
      );
      assert.match(result.errorText, /child\/process-tree lifetime is unknown/);
      assert.match(result.errorText, /allowance reservation remains pending/);
      assert.match(result.retryText, /unsettled pending reservation/);
      assert.equal(typeof result.pending?.id, "string");
      assert.equal(result.pending.reservedTokens, 100);
    } finally {
      if (existsSync(pidFile)) {
        const ownedPid = Number(readFileSync(pidFile, "utf8"));
        try {
          process.kill(-ownedPid, "SIGKILL");
        } catch (error) {
          assert.equal(error.code, "ESRCH");
        }
        await assertHeartbeatStopped(heartbeat);
      }
      wrapper?.kill("SIGKILL");
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "successful no-op process-tree signals reject at the absolute cleanup grace and preserve allowance",
  { skip: process.platform === "win32" },
  async () => {
    const f = repository();
    const ready = join(f.base, "noop-ready");
    const heartbeat = join(f.base, "noop-heartbeat");
    const pidFile = join(f.base, "noop-pid");
    const resultFile = join(f.base, "noop-result.json");
    const allowance = join(f.root, ".lantern-dev", "noop-allowance.json");
    const libUrl = new URL("../scripts/review-lib.mjs", import.meta.url).href;
    const allowanceUrl = new URL(
      "../scripts/review-allowance.mjs",
      import.meta.url,
    ).href;
    const source = `import fs from 'node:fs';import {runPhase} from ${JSON.stringify(libUrl)};import {dispatchWithAllowance} from ${JSON.stringify(allowanceUrl)};const root=${JSON.stringify(f.root)},directory=${JSON.stringify(join(f.root, ".lantern-dev"))},allowance=${JSON.stringify(allowance)},output=${JSON.stringify(join(f.root, ".lantern-dev", "noop-native.json"))};let calls=0,errorText,retryText,rejectionElapsedMs;const request={root,requestedPath:allowance,limits:{tokens:100,activeMs:10000},report:{inputSha256:'source',range:{base:'base',head:'head'},reviewContext:{sha256:'context'}},identity:'full',selectedCount:1,budget:100,args:['review','--max-tokens-budget','100','--output',output],directory,nativeReviewSlot:(options)=>options.run({onSpawn(){},onCleanupConfirmed(){}})};const runner=async (_name,_command,args,options)=>{calls++;const phase=runPhase('noop',process.execPath,['-e',${JSON.stringify(heartbeatSource(ready, heartbeat))}],{...options,signalProcessTree:(child,_signal)=>{fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid))}});for(let attempt=0;attempt<200&&!fs.existsSync(${JSON.stringify(ready)});attempt++)await new Promise(resolve=>setTimeout(resolve,10));if(!fs.existsSync(${JSON.stringify(ready)}))throw new Error('owned child failed to become ready');process.emit('SIGTERM');setTimeout(()=>process.emit('SIGTERM'),300);setTimeout(()=>process.emit('SIGINT'),600);const started=Date.now();try{return await phase}catch(error){rejectionElapsedMs=Date.now()-started;throw error}};try{await dispatchWithAllowance({...request,runner})}catch(error){errorText=error.message}try{await dispatchWithAllowance({...request,runner:async()=>{calls++;throw new Error('must not redispatch')}})}catch(error){retryText=error.message}const state=JSON.parse(fs.readFileSync(allowance,'utf8'));fs.writeFileSync(${JSON.stringify(resultFile)},JSON.stringify({calls,errorText,retryText,rejectionElapsedMs,pending:state.pending}));`;
    let wrapper;
    try {
      wrapper = spawn(process.execPath, ["--input-type=module", "-e", source], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      wrapper.stderr.setEncoding("utf8");
      wrapper.stderr.on("data", (chunk) => (stderr += chunk));
      const exited = new Promise((resolve) => wrapper.once("exit", resolve));
      const watchdog = setTimeout(() => wrapper.kill("SIGKILL"), 5_000);
      assert.equal(await exited, 0, stderr);
      clearTimeout(watchdog);
      const result = JSON.parse(readFileSync(resultFile, "utf8"));
      assert.equal(result.calls, 1, "pending retry must not dispatch again");
      assert.ok(
        result.rejectionElapsedMs >= 900 && result.rejectionElapsedMs < 1_500,
        "no-op SIGTERM and SIGKILL must reject at the fixed cleanup grace",
      );
      assert.match(result.errorText, /child\/process-tree lifetime is unknown/);
      assert.match(result.errorText, /no direct-child exit was observed/);
      assert.match(result.errorText, /allowance reservation remains pending/);
      assert.match(result.retryText, /unsettled pending reservation/);
      assert.equal(typeof result.pending?.id, "string");
      assert.equal(result.pending.reservedTokens, 100);
    } finally {
      if (existsSync(pidFile)) {
        const ownedPid = Number(readFileSync(pidFile, "utf8"));
        try {
          process.kill(-ownedPid, "SIGKILL");
        } catch (error) {
          assert.equal(error.code, "ESRCH");
        }
        await assertHeartbeatStopped(heartbeat);
      }
      wrapper?.kill("SIGKILL");
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test(
  "cleanup grace probes the owned process group after the direct child exits",
  { skip: process.platform === "win32" },
  async () => {
    const f = repository();
    const ready = join(f.base, "descendant-ready");
    const heartbeat = join(f.base, "descendant-heartbeat");
    const pidFile = join(f.base, "owned-process-group");
    const exitFile = join(f.base, "direct-child-exit-code");
    const resultFile = join(f.base, "descendant-result.json");
    const allowance = join(f.root, ".lantern-dev", "descendant-allowance.json");
    const libUrl = new URL("../scripts/review-lib.mjs", import.meta.url).href;
    const allowanceUrl = new URL(
      "../scripts/review-allowance.mjs",
      import.meta.url,
    ).href;
    const parentSource = `process.on('SIGTERM',()=>process.exit(143));require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(heartbeatSource(ready, heartbeat))}],{stdio:'ignore'});setInterval(()=>{},1000);`;
    const source = `import fs from 'node:fs';import {runPhase} from ${JSON.stringify(libUrl)};import {dispatchWithAllowance} from ${JSON.stringify(allowanceUrl)};const root=${JSON.stringify(f.root)},directory=${JSON.stringify(join(f.root, ".lantern-dev"))},allowance=${JSON.stringify(allowance)},output=${JSON.stringify(join(f.root, ".lantern-dev", "descendant-native.json"))};let calls=0,errorText,retryText,rejectionElapsedMs;const request={root,requestedPath:allowance,limits:{tokens:100,activeMs:10000},report:{inputSha256:'source',range:{base:'base',head:'head'},reviewContext:{sha256:'context'}},identity:'full',selectedCount:1,budget:100,args:['review','--max-tokens-budget','100','--output',output],directory,nativeReviewSlot:(options)=>options.run({onSpawn(){},onCleanupConfirmed(){}})};const runner=async (_name,_command,args,options)=>{calls++;const phase=runPhase('descendant',process.execPath,['-e',${JSON.stringify(parentSource)}],{...options,signalProcessTree:(child,signal)=>{fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));if(signal==='SIGKILL'){fs.writeFileSync(${JSON.stringify(exitFile)},String(child.exitCode));return}process.kill(-child.pid,signal)}});for(let attempt=0;attempt<200&&!fs.existsSync(${JSON.stringify(ready)});attempt++)await new Promise(resolve=>setTimeout(resolve,10));if(!fs.existsSync(${JSON.stringify(ready)}))throw new Error('owned descendant failed to become ready');process.emit('SIGTERM');const started=Date.now();try{return await phase}catch(error){rejectionElapsedMs=Date.now()-started;throw error}};try{await dispatchWithAllowance({...request,runner})}catch(error){errorText=error.message}try{await dispatchWithAllowance({...request,runner:async()=>{calls++;throw new Error('must not redispatch')}})}catch(error){retryText=error.message}const state=JSON.parse(fs.readFileSync(allowance,'utf8'));fs.writeFileSync(${JSON.stringify(resultFile)},JSON.stringify({calls,errorText,retryText,rejectionElapsedMs,directChildExitCode:fs.readFileSync(${JSON.stringify(exitFile)},'utf8'),pending:state.pending}));`;
    let wrapper;
    try {
      wrapper = spawn(process.execPath, ["--input-type=module", "-e", source], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      wrapper.stderr.setEncoding("utf8");
      wrapper.stderr.on("data", (chunk) => (stderr += chunk));
      const exited = new Promise((resolve) => wrapper.once("exit", resolve));
      const watchdog = setTimeout(() => wrapper.kill("SIGKILL"), 5_000);
      assert.equal(await exited, 0, stderr);
      clearTimeout(watchdog);
      const result = JSON.parse(readFileSync(resultFile, "utf8"));
      assert.equal(result.calls, 1, "pending retry must not dispatch again");
      assert.notEqual(
        result.directChildExitCode,
        "null",
        "the owned parent process must exit on TERM before the no-op SIGKILL",
      );
      assert.notEqual(
        readFileSync(heartbeat, "utf8"),
        "started",
        "the TERM-ignoring owned descendant must stay alive through cleanup grace",
      );
      assert.ok(
        result.rejectionElapsedMs < 1_500,
        "a live owned descendant must be detected within the absolute grace",
      );
      assert.match(result.errorText, /owned process group remained present/);
      assert.match(result.errorText, /child\/process-tree lifetime is unknown/);
      assert.match(result.errorText, /allowance reservation remains pending/);
      assert.match(result.retryText, /unsettled pending reservation/);
      assert.equal(typeof result.pending?.id, "string");
      assert.equal(result.pending.reservedTokens, 100);
    } finally {
      if (existsSync(pidFile)) {
        const ownedProcessGroupId = Number(readFileSync(pidFile, "utf8"));
        try {
          process.kill(-ownedProcessGroupId, "SIGKILL");
        } catch (error) {
          assert.equal(error.code, "ESRCH");
        }
        await assertHeartbeatStopped(heartbeat);
      }
      wrapper?.kill("SIGKILL");
      rmSync(f.base, { recursive: true, force: true });
    }
  },
);

test("runPhase reports spawn failures instead of recording a successful phase", async () => {
  const f = repository();
  try {
    await assert.rejects(
      runPhase("spawn-error", "ocr-command-that-does-not-exist", [], {
        root: f.root,
        directory: join(f.root, ".lantern-dev"),
      }),
      { code: "ENOENT" },
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("runPhase reports confirmed process absence when cleanup observation throws", async () => {
  const f = repository();
  try {
    await assert.rejects(
      runPhase(
        "cleanup-observer-error",
        process.execPath,
        ["-e", "process.exit(0)"],
        {
          root: f.root,
          directory: join(f.root, ".lantern-dev"),
          timeoutMs: 5_000,
          onSpawn(event) {
            assert.equal(event.processGroupId, event.pid);
          },
          onCleanupConfirmed() {
            throw new Error("injected cleanup observer persistence failure");
          },
        },
      ),
      (error) => {
        assert.match(error.message, /process lifecycle could not be recorded/);
        assert.match(
          error.message,
          /injected cleanup observer persistence failure/,
        );
        assert.match(error.message, /owned process group .* confirmed absent/);
        assert.doesNotMatch(error.message, /lifetime is unknown/);
        return true;
      },
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("failed reservation write preserves existing allowance and cleans its temp", async () => {
  const f = repository();
  const path = join(f.root, ".lantern-dev", "write-failure-allowance.json");
  const output = join(f.root, ".lantern-dev", "write-failure-native.json");
  let runnerCalls = 0;
  try {
    await dispatchWithAllowance({
      root: f.root,
      requestedPath: path,
      report: report(),
      identity: "write-failure-seed",
      budget: 20,
      args: ["review", "--max-tokens-budget", "20", "--output", output],
      runner: async (_name, _command, args) => {
        runnerCalls++;
        writeFileSync(args.at(-1), JSON.stringify(raw({ tokens: 7 })));
        return { exitCode: 0, log: "fixture.log" };
      },
      directory: join(f.root, ".lantern-dev"),
    });
    const previous = readFileSync(path, "utf8");
    const unrelatedTemp = join(
      f.root,
      ".lantern-dev",
      "write-failure-allowance.unrelated.tmp",
    );
    writeFileSync(unrelatedTemp, "leave this file alone\n");
    await assert.rejects(
      dispatchWithAllowance({
        root: f.root,
        requestedPath: path,
        report: report(),
        identity: "write-failure-next",
        budget: 20,
        args: ["review", "--max-tokens-budget", "20", "--output", output],
        runner: async () => {
          runnerCalls++;
          return { exitCode: 0, log: "fixture.log" };
        },
        directory: join(f.root, ".lantern-dev"),
        fileOps: {
          writeFileSync() {
            throw new Error("injected reservation write failure");
          },
        },
      }),
      /injected reservation write failure/,
    );
    assert.equal(runnerCalls, 1, "reservation failure must precede dispatch");
    assert.equal(readFileSync(path, "utf8"), previous);
    assert.equal(
      readFileSync(unrelatedTemp, "utf8"),
      "leave this file alone\n",
    );
    assert.equal(
      readdirSync(join(f.root, ".lantern-dev")).some(
        (name) =>
          name.startsWith("write-failure-allowance.json.") &&
          name.endsWith(".tmp"),
      ),
      false,
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("failed settlement rename preserves the pending reservation and cleans its temp", async () => {
  const f = repository();
  const path = join(f.root, ".lantern-dev", "settlement-allowance.json");
  let renames = 0;
  let pendingContents;
  const output = join(f.root, ".lantern-dev", "settlement-native.json");
  try {
    await assert.rejects(
      dispatchWithAllowance({
        root: f.root,
        requestedPath: path,
        report: report(),
        identity: "settlement-rename-failure",
        budget: 20,
        args: ["review", "--max-tokens-budget", "20", "--output", output],
        runner: async () => {
          pendingContents = readFileSync(path, "utf8");
          writeFileSync(output, JSON.stringify(raw({ tokens: 7 })));
          return { exitCode: 0, log: "fixture.log" };
        },
        directory: join(f.root, ".lantern-dev"),
        fileOps: {
          renameSync(temp, target) {
            renames++;
            if (renames === 2)
              throw new Error("injected settlement rename failure");
            renameSync(temp, target);
          },
        },
      }),
      /injected settlement rename failure/,
    );
    assert.equal(renames, 2);
    assert.ok(pendingContents);
    assert.equal(readFileSync(path, "utf8"), pendingContents);
    assert.ok(JSON.parse(pendingContents).pending);
    assert.deepEqual(
      readdirSync(join(f.root, ".lantern-dev")).filter(
        (name) =>
          name.startsWith("settlement-allowance.json.") &&
          name.endsWith(".tmp"),
      ),
      [],
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("dispatch rejects malformed native flags before reserving or calling the provider", async () => {
  const f = repository();
  const path = join(f.root, ".lantern-dev", "flags.json");
  let calls = 0;
  const valid = nativeArgs(f.root);
  const cases = [
    ["review", "--output", valid.at(-1)],
    ["review", "--max-tokens-budget", "--output", valid.at(-1)],
    ["review", "--max-tokens-budget", "NaN", "--output", valid.at(-1)],
    [...valid, "--max-tokens-budget", "10"],
    valid.slice(0, 3),
    [...valid, "--output", valid.at(-1)],
  ];
  try {
    for (const args of cases) {
      await assert.rejects(
        dispatchWithAllowance({
          root: f.root,
          requestedPath: path,
          report: report(),
          identity: "flags",
          budget: 10,
          args,
          runner: async () => {
            calls++;
            return { exitCode: 0 };
          },
        }),
        /requires|positive integer/,
      );
      assert.equal(calls, 0);
      assert.equal(existsSync(path), false);
      assert.equal(existsSync(`${path}.lock`), false);
    }
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("relative native output is resolved against the runner root", async () => {
  const f = repository();
  const output = join(f.root, ".lantern-dev", "relative.json");
  try {
    assert.notEqual(process.cwd(), f.root);
    const result = await dispatchWithAllowance({
      root: f.root,
      requestedPath: join(f.root, ".lantern-dev", "relative-allowance.json"),
      report: report(),
      identity: "relative",
      budget: 10,
      args: [
        "review",
        "--max-tokens-budget",
        "100",
        "--output",
        ".lantern-dev/relative.json",
      ],
      runner: async (_name, _command, args) => {
        assert.equal(
          args.at(-1),
          join(realpathSync(dirname(output)), "relative.json"),
        );
        assert.equal(args[2], "10");
        writeFileSync(output, JSON.stringify(raw({ tokens: 3 })));
        return { exitCode: 0 };
      },
    });
    assert.equal(
      JSON.parse(readFileSync(result.allowancePath, "utf8")).spent.tokens,
      3,
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("native output cannot overwrite bookkeeping or escape ignored artifacts", async () => {
  const f = repository();
  const file = join(f.root, ".lantern-dev", "collision.json");
  const source = join(f.root, "source.js");
  const original = readFileSync(source, "utf8");
  const link = join(f.root, ".lantern-dev", "output-link.json");
  const { symlinkSync } = await import("node:fs");
  symlinkSync(source, link);
  let calls = 0;
  try {
    for (const output of [
      file,
      `${file}.lock`,
      join(`${file}.lock`, "native.json"),
      source,
      link,
    ]) {
      await assert.rejects(
        dispatchWithAllowance({
          root: f.root,
          requestedPath: file,
          report: report(),
          identity: "collision",
          budget: 10,
          args: ["review", "--max-tokens-budget", "10", "--output", output],
          runner: async () => {
            calls++;
            return { exitCode: 0 };
          },
        }),
        /bookkeeping|Git-ignored|symlink/,
      );
      assert.equal(calls, 0);
      assert.equal(existsSync(file), false);
      assert.equal(existsSync(`${file}.lock`), false);
      assert.equal(readFileSync(source, "utf8"), original);
    }
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});
