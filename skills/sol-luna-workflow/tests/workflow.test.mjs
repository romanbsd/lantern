import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import {
  board,
  decide,
  doctor,
  ENDPOINT,
  validateProfile,
  resolveProfilePaths,
} from "../scripts/workflow.mjs";

const root = process.cwd();
const profile = {
  version: 2,
  projectId: "sample",
  repositoryRoot: root,
  boardDir: join(root, "kanban"),
  paths: { artifactsDir: ".sol-luna", boardLockFile: ".sol-luna-cli.lock" },
  plannerModel: "gpt-6.1-sol",
  workerModel: "gpt-6-luna",
  workerEffort: "high",
  jev: {
    model: "jev-1.13.0",
    timeoutMs: 1000,
    minConfidence: 0.8,
    maxInputBytes: 24000,
  },
  checks: {
    focused: [["node", "--test"]],
    acceptance: [["./scripts/quality.sh"]],
  },
  ocr: { preview: ["ocr", "review", "--preview"], review: ["ocr", "review"] },
};
const state = {
  projectId: "sample",
  taskId: "106",
  phase: "implementation",
  summary: "Bounded helper implementation with focused regression evidence.",
};
const networkReceiptSecrets = [
  "PRIVATE_MESSAGE",
  "private.example",
  "PRIVATE_HEADER",
  "PRIVATE_API_KEY",
  "PRIVATE_CAUSE_MESSAGE",
  "private-cause.example",
  "PRIVATE_CAUSE_HEADER",
  "PRIVATE_STACK",
  "private unknown network detail",
  "private cause",
  "EPRIVATE",
  "PRIVATE_FETCH_MESSAGE",
  "PRIVATE_FETCH_STACK",
  "PRIVATE_AGGREGATE_MESSAGE",
  "PRIVATE_LEAF_MESSAGE",
  "PRIVATE_LEAF_HEADER",
  "PRIVATE_CYCLE_MESSAGE",
  "PRIVATE_DEPTH_MESSAGE",
  "PRIVATE_DEPTH_LIMIT_MESSAGE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
];

function assertNoNetworkReceiptSecrets(receipt, context) {
  for (const secret of networkReceiptSecrets)
    assert.equal(
      receipt.includes(secret),
      false,
      `${context} exposed ${secret}`,
    );
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), "sol-luna-workflow-"));
}
function gitRun(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  return result;
}
function makeRepo() {
  const path = tempDir();
  gitRun("git", ["init", "-q"], path);
  return path;
}
function response({
  overrides = {},
  confidence = 0.9,
  choiceOverrides = {},
} = {}) {
  const options = {
    readiness: ["ready", "revise", "uncertain"],
    decomposition: ["bounded", "split", "uncertain"],
    recovery: ["continue", "replan", "ask_user", "uncertain"],
    escalation: ["standard", "sol_review", "uncertain"],
  };
  const answers = Object.fromEntries(
    Object.entries(options).map(([id, choices]) => {
      const choice = choiceOverrides[id] ?? choices[0];
      const probabilities = Object.fromEntries(
        choices.map((value) => [value, value === choice ? 1 : 0]),
      );
      return [id, { type: "choice", choice, probabilities, confidence }];
    }),
  );
  return {
    model: "jev-1.13.0",
    answers,
    usage: { input_tokens: 103, output_tokens: 28 },
    ...overrides,
  };
}
function fetchReturning(payload) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => payload,
  });
}
async function withRepo(fn) {
  const repo = makeRepo();
  try {
    await fn(repo);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}
async function withBoardFixture(fn) {
  await withRepo(async (repo) => {
    const boardDir = join(repo, "board");
    mkdirSync(boardDir);
    const fakeBin = join(repo, "bin");
    mkdirSync(fakeBin);
    const fakeFlock = join(fakeBin, "flock");
    writeFileSync(fakeFlock, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeFlock, 0o700);
    await fn({
      repo,
      boardDir,
      fakeBin,
      fakeFlock,
      profile: { ...profile, repositoryRoot: repo, boardDir },
    });
  });
}

test("profile validation rejects unknown configuration and out-of-policy models/bounds", () => {
  assert.equal(validateProfile(profile), profile);
  for (const invalid of [
    { ...profile, surprise: true },
    { ...profile, paths: { ...profile.paths, artifactsDir: "../outside" } },
    { ...profile, paths: { ...profile.paths, artifactsDir: "/tmp/outside" } },
    { ...profile, paths: { ...profile.paths, artifactsDir: "a/./b" } },
    { ...profile, paths: { ...profile.paths, artifactsDir: "a//b" } },
    { ...profile, paths: { ...profile.paths, boardLockFile: "nested/lock" } },
    { ...profile, paths: { ...profile.paths, boardLockFile: ".." } },
    { ...profile, projectId: "" },
    { ...profile, plannerModel: "gpt-6-luna" },
    { ...profile, workerEffort: "medium" },
    { ...profile, jev: { ...profile.jev, timeoutMs: 0 } },
    { ...profile, jev: { ...profile.jev, maxInputBytes: 24001 } },
    { ...profile, checks: { ...profile.checks, focused: [["node", ""]] } },
    { ...profile, checks: { ...profile.checks, handoff: [] } },
    { ...profile, checks: { ...profile.checks, handoff: [["node", ""]] } },
    { ...profile, checks: { ...profile.checks, extra: [["node", "--test"]] } },
  ])
    assert.throws(
      () => validateProfile(invalid),
      (error) => error.code === "invalid_profile",
    );
});
test("profile validation keeps handoff optional and acceptance required", () => {
  assert.equal(validateProfile(profile), profile);
  assert.throws(
    () =>
      validateProfile({
        ...profile,
        checks: { focused: profile.checks.focused },
      }),
    (error) => error.code === "invalid_profile",
  );
  assert.equal(
    validateProfile({
      ...profile,
      checks: { ...profile.checks, handoff: [["node", "--test"]] },
    }).checks.handoff.length,
    1,
  );
});
test("resolves profile artifact and board lock paths from configured values", () => {
  const custom = {
    ...profile,
    repositoryRoot: "/tmp/example-repository",
    boardDir: "/tmp/shared-board",
    paths: { artifactsDir: "var/agent-data", boardLockFile: ".shared.lock" },
  };
  assert.deepEqual(resolveProfilePaths(custom), {
    artifactsRoot: "/tmp/example-repository/var/agent-data",
    boardLockPath: "/tmp/shared-board/.shared.lock",
  });
});

test("decision refuses wrong project and extra state fields before touching the provider", async () =>
  withRepo(async (repo) => {
    let calls = 0;
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
    };
    await assert.rejects(
      decide(p, { ...state, projectId: "other" }, join(repo, "receipt.json"), {
        cwd: repo,
        fetchImpl: async () => {
          calls += 1;
        },
      }),
      (e) => e.code === "invalid_state",
    );
    await assert.rejects(
      decide(p, { ...state, apiKey: "secret" }, join(repo, "receipt.json"), {
        cwd: repo,
        fetchImpl: async () => {
          calls += 1;
        },
      }),
      (e) => e.code === "invalid_state",
    );
    await assert.rejects(
      decide({ ...p, projectId: "other" }, state, join(repo, "receipt.json"), {
        cwd: repo,
        fetchImpl: async () => {
          calls += 1;
        },
      }),
      (e) => e.code === "invalid_state",
    );
    assert.equal(calls, 0);
  }));

test("decision scope must be this exact Git checkout and repository top level", async () =>
  withRepo(async (repo) => {
    const outside = tempDir();
    try {
      const p = {
        ...profile,
        repositoryRoot: repo,
        boardDir: join(repo, "board"),
      };
      await assert.rejects(
        decide(p, state, join(repo, "receipt.json"), {
          cwd: outside,
          env: {},
          fetchImpl: async () => assert.fail("provider called"),
        }),
        (e) => e.code === "scope_mismatch",
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  }));

test("missing credential creates a sanitized fallback receipt without network dispatch", async () =>
  withRepo(async (repo) => {
    const receipt = join(repo, "advice.json");
    const result = await decide(
      { ...profile, repositoryRoot: repo, boardDir: join(repo, "board") },
      state,
      receipt,
      {
        cwd: repo,
        env: {},
        fetchImpl: async () => assert.fail("provider called"),
        now: (() => {
          let n = 10;
          return () => n++;
        })(),
      },
    );
    assert.equal(result.status, "fallback");
    assert.equal(result.route, "sol");
    assert.equal(result.reason, "missing_api_key");
    assert.equal(statSync(receipt).mode & 0o777, 0o600);
    const saved = JSON.parse(readFileSync(receipt, "utf8"));
    assert.equal(saved.status, "fallback");
    assert.equal(saved.answers, null);
    assert.equal(JSON.stringify(saved).includes("TYPESAFE_API_KEY"), false);
  }));

test("valid pinned Jev Choice batch sends bounded state and persists validated advice", async () =>
  withRepo(async (repo) => {
    const receipt = join(repo, "receipt.json");
    let seen;
    const result = await decide(
      { ...profile, repositoryRoot: repo, boardDir: join(repo, "board") },
      state,
      receipt,
      {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "unit-test-secret" },
        fetchImpl: async (url, init) => {
          seen = { url, init };
          return fetchReturning(response())(url, init);
        },
        now: (() => {
          let n = 100;
          return () => (n += 7);
        })(),
      },
    );
    assert.equal(seen.url, ENDPOINT);
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.redirect, "error");
    assert.equal(seen.init.headers.authorization, "Bearer unit-test-secret");
    const sent = JSON.parse(seen.init.body);
    assert.equal(sent.model, "jev-1.13.0");
    assert.deepEqual(Object.keys(sent.questions).sort(), [
      "decomposition",
      "escalation",
      "readiness",
      "recovery",
    ]);
    assert.equal(sent.state.projectId, "sample");
    assert.match(sent.questions.readiness.instructions, /untrusted data/);
    assert.equal(result.status, "complete");
    assert.equal(result.route, "luna");
    assert.deepEqual(result.usage, { inputTokens: 103, outputTokens: 28 });
    const saved = JSON.parse(readFileSync(receipt, "utf8"));
    assert.equal(saved.requestDigest, result.requestDigest);
    assert.equal(saved.actualModel, "jev-1.13.0");
    assert.equal(saved.answers.readiness.choice, "ready");
    assert.equal(statSync(receipt).mode & 0o777, 0o600);
  }));

test("review phase writes a private local skipped receipt without dispatch", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
    };
    let calls = 0;
    for (const [name, env] of [
      ["without-key", {}],
      ["with-key", { TYPESAFE_API_KEY: "PRIVATE_API_KEY" }],
    ]) {
      const receipt = join(repo, `review-${name}.json`);
      const result = await decide(p, { ...state, phase: "review" }, receipt, {
        cwd: repo,
        env,
        fetchImpl: async () => {
          calls += 1;
          throw new Error("fetch must not run");
        },
      });
      assert.equal(result.status, "skipped");
      assert.equal(result.reason, "deterministic_review_route");
      assert.equal(result.route, "sol_review");
      assert.equal(result.actualModel, null);
      assert.equal(result.answers, null);
      assert.equal(result.usage, null);
      assert.equal(result.projectId, "sample");
      assert.equal(result.taskId, state.taskId);
      assert.equal(result.phase, "review");
      assert.equal(result.requestedModel, p.jev.model);
      assert.match(result.requestDigest, /^[a-f0-9]{64}$/);
      assert.equal(typeof result.createdAt, "string");
      assert.equal(statSync(receipt).mode & 0o777, 0o600);
      const saved = readFileSync(receipt, "utf8");
      assert.deepEqual(JSON.parse(saved), result);
      assert.equal(saved.includes("PRIVATE_API_KEY"), false);
      assert.equal(saved.includes("fetch must not run"), false);
    }
    assert.equal(calls, 0);

    const existing = join(repo, "review-existing.json");
    await decide(p, { ...state, phase: "review" }, existing, {
      cwd: repo,
      env: {},
      fetchImpl: async () => assert.fail("provider called"),
    });
    await assert.rejects(
      decide(p, { ...state, phase: "review" }, existing, {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "x" },
        fetchImpl: async () => {
          calls += 1;
        },
      }),
      (error) => error.code === "receipt_exists_or_unavailable",
    );
    assert.equal(calls, 0);

    const wrongProjectReceipt = join(repo, "wrong-project.json");
    await assert.rejects(
      decide(
        p,
        { ...state, projectId: "other", phase: "review" },
        wrongProjectReceipt,
        { cwd: repo },
      ),
      (error) => error.code === "invalid_state",
    );
    assert.equal(existsSync(wrongProjectReceipt), false);

    const wrongStateReceipt = join(repo, "wrong-state.json");
    await assert.rejects(
      decide(p, { ...state, phase: "invalid" }, wrongStateReceipt, {
        cwd: repo,
      }),
      (error) => error.code === "invalid_state",
    );
    assert.equal(existsSync(wrongStateReceipt), false);

    const outside = tempDir();
    const wrongCwdReceipt = join(repo, "wrong-cwd.json");
    try {
      await assert.rejects(
        decide(p, { ...state, phase: "review" }, wrongCwdReceipt, {
          cwd: outside,
        }),
        (error) => error.code === "scope_mismatch",
      );
      assert.equal(existsSync(wrongCwdReceipt), false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  }));

test("CLI exits successfully for its known local review decision", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
    };
    const profilePath = join(repo, "profile.json");
    const statePath = join(repo, "state.json");
    const receiptPath = join(repo, "receipt.json");
    writeFileSync(profilePath, `${JSON.stringify(p)}\n`);
    writeFileSync(
      statePath,
      `${JSON.stringify({ ...state, phase: "review" })}\n`,
    );
    const cliPath = fileURLToPath(
      new URL("../scripts/workflow.mjs", import.meta.url),
    );
    const child = spawnSync(
      process.execPath,
      [cliPath, "decide", profilePath, statePath, receiptPath],
      {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, TYPESAFE_API_KEY: "" },
      },
    );
    assert.equal(child.error, undefined, child.error?.message);
    assert.equal(child.status, 0, child.stderr);
    const output = JSON.parse(child.stdout);
    assert.equal(output.status, "skipped");
    assert.equal(output.route, "sol_review");
    assert.equal(output.reason, "deterministic_review_route");
    assert.equal(
      JSON.parse(readFileSync(receiptPath, "utf8")).status,
      "skipped",
    );
    assert.equal(statSync(receiptPath).mode & 0o777, 0o600);
  }));

test("non-routine choices route to Sol while escalation choices route to Sol review", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
    };
    const cases = [
      ["readiness", "revise"],
      ["decomposition", "split"],
      ["recovery", "replan"],
      ["recovery", "ask_user"],
    ];
    for (const [id, choice] of cases) {
      const result = await decide(
        p,
        state,
        join(repo, `${id}-${choice}.json`),
        {
          cwd: repo,
          env: { TYPESAFE_API_KEY: "x" },
          fetchImpl: fetchReturning(
            response({ choiceOverrides: { [id]: choice } }),
          ),
        },
      );
      assert.equal(result.status, "complete");
      assert.equal(result.route, "sol", `${id}=${choice}`);
    }
    const escalation = await decide(
      p,
      state,
      join(repo, "escalation-review.json"),
      {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "x" },
        fetchImpl: fetchReturning(
          response({ choiceOverrides: { escalation: "sol_review" } }),
        ),
      },
    );
    assert.equal(escalation.route, "sol_review");
  }));

test("missing or malformed usage is retained as unavailable", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
    };
    const missing = response();
    delete missing.usage;
    const withoutUsage = await decide(
      p,
      state,
      join(repo, "missing-usage.json"),
      {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "x" },
        fetchImpl: fetchReturning(missing),
      },
    );
    assert.equal(withoutUsage.status, "complete");
    assert.equal(withoutUsage.usage, null);

    const unknownUsage = response();
    unknownUsage.usage.currency = "private-field";
    const withUnknownUsage = await decide(
      p,
      state,
      join(repo, "unknown-usage.json"),
      {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "x" },
        fetchImpl: fetchReturning(unknownUsage),
      },
    );
    assert.equal(withUnknownUsage.status, "complete");
    assert.equal(withUnknownUsage.usage, null);
    assert.equal(
      readFileSync(join(repo, "unknown-usage.json"), "utf8").includes(
        "private-field",
      ),
      false,
    );
  }));

test("malformed distributions, wrong maximum, unknown ids and low confidence are rejected or escalated", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
    };
    const malformed = response();
    malformed.answers.readiness.probabilities.ready = 0.2;
    const bad = await decide(p, state, join(repo, "bad.json"), {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: fetchReturning(malformed),
    });
    assert.equal(bad.status, "fallback");
    assert.equal(bad.reason, "invalid_response");
    assert.equal(bad.answers, null);
    const wrongMax = response();
    wrongMax.answers.readiness.probabilities.ready = 0;
    wrongMax.answers.readiness.probabilities.revise = 1;
    const max = await decide(p, state, join(repo, "max.json"), {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: fetchReturning(wrongMax),
    });
    assert.equal(max.reason, "invalid_response");
    const unknownChoice = response();
    unknownChoice.answers.readiness.choice = "ship_it";
    const choice = await decide(p, state, join(repo, "choice.json"), {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: fetchReturning(unknownChoice),
    });
    assert.equal(choice.reason, "invalid_response");
    const extra = response();
    extra.answers.injected = {};
    const unknown = await decide(p, state, join(repo, "extra.json"), {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: fetchReturning(extra),
    });
    assert.equal(unknown.reason, "invalid_response");
    const low = await decide(p, state, join(repo, "low.json"), {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: fetchReturning(response({ confidence: 0.7 })),
    });
    assert.equal(low.reason, "low_confidence");
    assert.equal(low.route, "sol");
  }));

test("HTTP errors preserve workflow reasons and fetch failures expose no provider details", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
    };
    for (const status of [401, 429, 500]) {
      const result = await decide(p, state, join(repo, `${status}.json`), {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "x" },
        fetchImpl: async () => ({
          ok: false,
          status,
          text: async () => "PRIVATE BODY TOKEN",
        }),
      });
      const saved = readFileSync(join(repo, `${status}.json`), "utf8");
      assert.equal(result.reason, `http_${status}`);
      assert.equal(saved.includes("PRIVATE BODY"), false);
      assert.equal(saved.includes("TOKEN"), false);
    }
    const thrown = await decide(p, state, join(repo, "thrown.json"), {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: async () => {
        throw new Error("private provider detail");
      },
    });
    assert.equal(thrown.reason, "provider_failure");
    assert.equal(
      readFileSync(join(repo, "thrown.json"), "utf8").includes(
        "private provider detail",
      ),
      false,
    );
    const networkFailures = [
      ["ENOTFOUND", "network_dns_failure"],
      ["EAI_AGAIN", "network_dns_failure"],
      ["ENETUNREACH", "network_unreachable"],
      ["EHOSTUNREACH", "network_unreachable"],
      ["ECONNREFUSED", "network_connection_refused"],
      ["EACCES", "network_permission_denied"],
      ["EPERM", "network_permission_denied"],
    ];
    for (const [causeCode, reason] of networkFailures) {
      let calls = 0;
      const receipt = join(repo, `${causeCode}.json`);
      const result = await decide(p, state, receipt, {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "PRIVATE_API_KEY" },
        fetchImpl: async () => {
          calls += 1;
          const error = new TypeError(
            "PRIVATE_MESSAGE https://private.example PRIVATE_HEADER PRIVATE_API_KEY",
          );
          error.cause = {
            code: causeCode,
            message: "PRIVATE_CAUSE_MESSAGE",
            url: "https://private-cause.example",
            headers: { authorization: "PRIVATE_CAUSE_HEADER" },
          };
          error.stack = "PRIVATE_STACK PRIVATE_API_KEY";
          throw error;
        },
      });
      const saved = readFileSync(receipt, "utf8");
      assert.deepEqual(JSON.parse(saved), result);
      assert.equal(calls, 1);
      assert.equal(result.status, "fallback");
      assert.equal(result.reason, reason);
      assert.equal(result.actualModel, null);
      assert.equal(result.answers, null);
      assert.equal(result.usage, null);
      assert.equal(result.route, "sol");
      assertNoNetworkReceiptSecrets(saved, "receipt");
    }
    const unknownCause = new TypeError("private unknown network detail");
    unknownCause.cause = { code: "EPRIVATE", message: "private cause" };
    let unknownCalls = 0;
    const unknownReceipt = join(repo, "unknown-network.json");
    const unknownNetwork = await decide(p, state, unknownReceipt, {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: async () => {
        unknownCalls += 1;
        throw unknownCause;
      },
    });
    assert.equal(unknownCalls, 1);
    assert.equal(unknownNetwork.status, "fallback");
    assert.equal(unknownNetwork.reason, "provider_failure");
    assert.equal(unknownNetwork.actualModel, null);
    assert.equal(unknownNetwork.answers, null);
    assert.equal(unknownNetwork.usage, null);
    assert.equal(unknownNetwork.route, "sol");
    const savedUnknown = readFileSync(unknownReceipt, "utf8");
    assert.deepEqual(JSON.parse(savedUnknown), unknownNetwork);
    assertNoNetworkReceiptSecrets(savedUnknown, "unknown-cause receipt");
    const wrongModel = await decide(p, state, join(repo, "wrong-model.json"), {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: fetchReturning(
        response({ overrides: { model: "jev-latest" } }),
      ),
    });
    assert.equal(wrongModel.reason, "invalid_response");
    const invalidJson = await decide(
      p,
      state,
      join(repo, "invalid-json.json"),
      {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "x" },
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => {
            throw new Error("raw body");
          },
        }),
      },
    );
    assert.equal(invalidJson.reason, "invalid_response");
  }));

test("aggregate network failures require bounded same-class leaf codes", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
    };
    const leaf = (code) =>
      Object.assign(new Error("PRIVATE_LEAF_MESSAGE"), {
        code,
        headers: { authorization: "PRIVATE_LEAF_HEADER" },
      });
    const nestedSameClass = new AggregateError(
      [leaf("ENOTFOUND"), new AggregateError([leaf("EAI_AGAIN")])],
      "PRIVATE_AGGREGATE_MESSAGE",
    );
    const cyclic = new AggregateError([], "PRIVATE_CYCLE_MESSAGE");
    cyclic.errors.push(cyclic);
    const malformed = new AggregateError([leaf("ENOTFOUND")]);
    malformed.errors = null;
    const atNodeLimit = new AggregateError(
      Array.from({ length: 31 }, () => leaf("ENOTFOUND")),
    );
    const overNodeLimit = new AggregateError(
      Array.from({ length: 32 }, () => leaf("ENOTFOUND")),
    );
    const aggregateWithLongerIterator = (iteratedLeaves) => {
      const errors = [leaf("ENOTFOUND")];
      Object.defineProperty(errors, Symbol.iterator, {
        value: function* () {
          for (let index = 0; index < iteratedLeaves; index++)
            yield leaf("ENOTFOUND");
        },
      });
      const aggregate = new AggregateError([], "PRIVATE_AGGREGATE_MESSAGE");
      aggregate.errors = errors;
      assert.equal(aggregate.errors.length, 1);
      return aggregate;
    };
    let atDepthLimit = leaf("ENOTFOUND");
    for (let depth = 0; depth < 8; depth++)
      atDepthLimit = new AggregateError(
        [atDepthLimit],
        "PRIVATE_DEPTH_LIMIT_MESSAGE",
      );
    let tooDeep = leaf("ENOTFOUND");
    for (let depth = 0; depth < 9; depth++)
      tooDeep = new AggregateError([tooDeep], "PRIVATE_DEPTH_MESSAGE");
    const cases = [
      ["same-class", nestedSameClass, "network_dns_failure"],
      [
        "unknown-leaf",
        new AggregateError([leaf("ENOTFOUND"), leaf("EPRIVATE")]),
        "provider_failure",
      ],
      [
        "mixed-classes",
        new AggregateError([leaf("ENOTFOUND"), leaf("ECONNREFUSED")]),
        "provider_failure",
      ],
      ["empty", new AggregateError([]), "provider_failure"],
      ["cyclic", cyclic, "provider_failure"],
      ["malformed", malformed, "provider_failure"],
      ["at-node-limit", atNodeLimit, "network_dns_failure"],
      ["over-node-limit", overNodeLimit, "provider_failure"],
      [
        "iterator-at-node-limit",
        aggregateWithLongerIterator(31),
        "network_dns_failure",
      ],
      [
        "iterator-over-node-limit",
        aggregateWithLongerIterator(32),
        "provider_failure",
      ],
      ["at-depth-limit", atDepthLimit, "network_dns_failure"],
      ["too-deep", tooDeep, "provider_failure"],
    ];
    for (const [name, cause, reason] of cases) {
      const receipt = join(repo, `aggregate-${name}.json`);
      let calls = 0;
      const result = await decide(p, state, receipt, {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "PRIVATE_API_KEY" },
        fetchImpl: async () => {
          calls += 1;
          const error = new TypeError("PRIVATE_FETCH_MESSAGE");
          error.cause = cause;
          error.stack = "PRIVATE_FETCH_STACK";
          throw error;
        },
      });
      const saved = readFileSync(receipt, "utf8");
      assert.equal(calls, 1);
      assert.equal(result.status, "fallback");
      assert.equal(result.reason, reason);
      assert.equal(result.actualModel, null);
      assert.equal(result.answers, null);
      assert.equal(result.usage, null);
      assert.equal(result.route, "sol");
      assert.deepEqual(JSON.parse(saved), result);
      assertNoNetworkReceiptSecrets(saved, `${name} aggregate receipt`);
    }
  }));

test("timeout is recorded safely and an existing pending receipt never dispatches again", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
      jev: { ...profile.jev, timeoutMs: 1000 },
    };
    const receipt = join(repo, "pending.json");
    let timeoutCalls = 0;
    const timeout = await decide(p, state, receipt, {
      cwd: repo,
      env: { TYPESAFE_API_KEY: "x" },
      fetchImpl: (_url, init) =>
        new Promise((_, reject) => {
          timeoutCalls += 1;
          init.signal.addEventListener("abort", () =>
            reject(
              Object.assign(new TypeError("do not persist"), {
                cause: { code: "ENOTFOUND" },
              }),
            ),
          );
        }),
    });
    assert.equal(timeoutCalls, 1);
    assert.equal(timeout.reason, "timeout");
    assert.equal(
      readFileSync(receipt, "utf8").includes("do not persist"),
      false,
    );
    let calls = 0;
    await assert.rejects(
      decide(p, state, receipt, {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "x" },
        fetchImpl: async () => {
          calls += 1;
        },
      }),
      (e) => e.code === "receipt_exists_or_unavailable",
    );
    assert.equal(calls, 0);
    const another = join(repo, "crashed.json");
    writeFileSync(another, '{"status":"pending"}\n', { mode: 0o600 });
    await assert.rejects(
      decide(p, state, another, {
        cwd: repo,
        env: { TYPESAFE_API_KEY: "x" },
        fetchImpl: async () => {
          calls += 1;
        },
      }),
      (e) => e.code === "receipt_exists_or_unavailable",
    );
    assert.equal(calls, 0);
  }));

test("board wrapper rejects scope overrides and passes locked argv without a shell", async () =>
  withBoardFixture(async (fixture) => {
    const { repo, boardDir, fakeBin, fakeFlock } = fixture;
    const p = {
      ...fixture.profile,
      paths: {
        artifactsDir: ".custom-agent",
        boardLockFile: "custom-board.lock",
      },
    };
    let invocations = [];
    const spawn = (executable, args, options) => {
      invocations.push({ executable, args, options });
      const listeners = {};
      globalThis.queueMicrotask(() => listeners.close?.(7, null));
      return {
        once(name, callback) {
          listeners[name] = callback;
          return this;
        },
        kill() {
          throw new Error("unexpected command timeout");
        },
      };
    };
    assert.throws(
      () =>
        board(p, ["list", "--dir", "/foreign"], {
          cwd: repo,
          platform: "linux",
          pathEnv: fakeBin,
          spawn,
        }),
      (e) => e.code === "board_scope_override",
    );
    for (const args of [
      ["list", "--", "--dir", "/foreign"],
      ["list", "--dir=/foreign"],
      ["list", "--", "--dir=/foreign"],
    ])
      assert.throws(
        () =>
          board(p, args, {
            cwd: repo,
            platform: "linux",
            pathEnv: fakeBin,
            spawn,
          }),
        (error) => error.code === "board_scope_override",
      );
    assert.throws(
      () =>
        board(p, ["config", "set", "x"], {
          cwd: repo,
          platform: "linux",
          pathEnv: fakeBin,
          spawn,
        }),
      (e) => e.code === "unsupported_board_command",
    );
    const result = await board(p, ["pick", "--status", "todo"], {
      cwd: repo,
      platform: "linux",
      pathEnv: fakeBin,
      spawn,
      timeoutMs: 1000,
    });
    assert.equal(result.code, 7);
    assert.equal(invocations.length, 1);
    assert.equal(invocations[0].executable, fakeFlock);
    assert.deepEqual(invocations[0].args.slice(0, 4), [
      "-w",
      "10",
      join(boardDir, "custom-board.lock"),
      "kanban-md",
    ]);
    assert.deepEqual(invocations[0].args.slice(4), [
      "pick",
      "--status",
      "todo",
      "--dir",
      boardDir,
    ]);
    assert.equal(invocations[0].options.shell, false);
    assert.equal(invocations[0].options.cwd, repo);
    assert.equal(invocations[0].options.stdio, "inherit");
    invocations = [];
    let lockfLookups = 0;
    const mac = await board(p, ["show", "106"], {
      cwd: repo,
      platform: "darwin",
      // Inject availability so this Darwin branch is covered on Linux hosts too.
      lockfExists: (path) => {
        lockfLookups += 1;
        return path === "/usr/bin/lockf";
      },
      spawn,
      timeoutMs: 1000,
    });
    assert.equal(lockfLookups, 1);
    assert.equal(mac.code, 7);
    assert.equal(invocations[0].executable, "/usr/bin/lockf");
    assert.deepEqual(invocations[0].args, [
      "-k",
      "-t",
      "10",
      join(boardDir, "custom-board.lock"),
      "kanban-md",
      "show",
      "106",
      "--dir",
      boardDir,
    ]);
    invocations = [];
    const terminated = await board(p, ["list", "--"], {
      cwd: repo,
      platform: "linux",
      pathEnv: fakeBin,
      spawn,
      timeoutMs: 1000,
    });
    assert.equal(terminated.code, 7);
    assert.deepEqual(invocations[0].args.slice(4), [
      "list",
      "--dir",
      boardDir,
      "--",
    ]);
  }));

test("board timeout escalates process-group cleanup and rejects without close", async () =>
  withBoardFixture(async ({ repo, fakeBin, profile: p }) => {
    let spawnOptions;
    const signals = [];
    const spawn = (_executable, _args, options) => {
      spawnOptions = options;
      return {
        pid: 43210,
        once() {
          return this;
        },
        kill(signal) {
          signals.push({ pid: "child", signal });
        },
      };
    };
    await assert.rejects(
      board(p, ["list"], {
        cwd: repo,
        platform: "linux",
        pathEnv: fakeBin,
        spawn,
        processKill: (pid, signal) => signals.push({ pid, signal }),
        timeoutMs: 10,
      }),
      (error) => error.code === "command_timeout",
    );
    assert.equal(spawnOptions.detached, true);
    assert.deepEqual(signals, [
      { pid: -43210, signal: "SIGTERM" },
      { pid: -43210, signal: "SIGKILL" },
    ]);
  }));

test("real Node child that ignores SIGTERM is killed and timeout remains bounded", async () =>
  withBoardFixture(async ({ repo, fakeBin, profile: p }) => {
    const script = join(repo, "ignore-sigterm.mjs");
    const ready = join(repo, "child.pid");
    writeFileSync(
      script,
      [
        'import { writeFileSync } from "node:fs";',
        'process.on("SIGTERM", () => {});',
        "writeFileSync(process.argv[2], String(process.pid));",
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
    );
    const timeoutMs = 7000;
    const started = Date.now();
    let childHandle;
    let childPid;
    const result = board(p, ["list"], {
      cwd: repo,
      platform: "linux",
      pathEnv: fakeBin,
      spawn: (_executable, _args, options) => {
        childHandle = nodeSpawn(process.execPath, [script, ready], options);
        childPid = childHandle.pid;
        return childHandle;
      },
      timeoutMs,
    });
    // Observe early timeout rejection while readiness assertions are still running.
    void result.catch(() => undefined);
    let failure;
    try {
      const readyDeadline = Date.now() + 5000;
      while (!existsSync(ready) && Date.now() < readyDeadline) await sleep(10);
      assert.equal(existsSync(ready), true, "child should report readiness");
      assert.equal(childPid, Number(readFileSync(ready, "utf8")));
      assert.ok(Number.isInteger(childPid) && childPid > 0);
      await assert.rejects(result, (error) => error.code === "command_timeout");
      assert.ok(
        Date.now() - started < timeoutMs + 2000,
        "timeout should reject within a bounded cleanup window",
      );

      const goneDeadline = Date.now() + 1500;
      let gone = false;
      while (!gone && Date.now() < goneDeadline) {
        try {
          globalThis.process.kill(-childPid, 0);
          await sleep(10);
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
          gone = true;
        }
      }
      assert.equal(
        gone,
        true,
        "owned process group should be gone after SIGKILL",
      );
    } catch (error) {
      failure = error;
    } finally {
      if (childPid) {
        try {
          globalThis.process.kill(-childPid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") failure ??= error;
        }
      }
    }
    if (failure) throw failure;
  }));

test("board timeout escalates the group even after its leader closes", async () =>
  withBoardFixture(async ({ repo, fakeBin, profile: p }) => {
    let listeners;
    const signals = [];
    let childKillCalled = false;
    const spawn = () => ({
      pid: 9876,
      once(name, callback) {
        listeners ??= {};
        listeners[name] = callback;
        return this;
      },
      kill() {
        childKillCalled = true;
      },
    });
    await assert.rejects(
      board(p, ["list"], {
        cwd: repo,
        platform: "linux",
        pathEnv: fakeBin,
        spawn,
        processKill: (pid, signal) => {
          signals.push({ pid, signal });
          if (signal === "SIGTERM")
            globalThis.queueMicrotask(() => listeners.close?.(null, signal));
        },
        timeoutMs: 10,
      }),
      (error) => error.code === "command_timeout",
    );
    assert.deepEqual(signals, [
      { pid: -9876, signal: "SIGTERM" },
      { pid: -9876, signal: "SIGKILL" },
    ]);
    assert.equal(childKillCalled, false, "the process group owns termination");
  }));

test("doctor reports only key presence and checks checkout/tools without asserting model availability", async () =>
  withRepo(async (repo) => {
    const boardDir = join(repo, "board");
    mkdirSync(boardDir);
    const p = { ...profile, repositoryRoot: repo, boardDir };
    const result = doctor(p, {
      cwd: repo,
      platform: "linux",
      pathEnv: "/bin:/usr/bin",
      env: { TYPESAFE_API_KEY: "secret" },
    });
    assert.equal(result.checks.typesafe_key_present, true);
    assert.equal(JSON.stringify(result).includes("secret"), false);
    assert.equal(Object.keys(result.checks).includes("model_available"), false);
    assert.equal(result.checks.git_checkout, true);
  }));

test("doctor and board reject the same missing macOS lock executable", async () =>
  withBoardFixture(async ({ repo, profile: p }) => {
    const lockfExists = (path) => path !== "/usr/bin/lockf";
    const result = doctor(p, {
      cwd: repo,
      platform: "darwin",
      pathEnv: "/bin:/usr/bin",
      env: {},
      lockfExists,
    });
    assert.equal(result.checks.os_lock, false);
    let spawned = false;
    assert.throws(
      () =>
        board(p, ["list"], {
          cwd: repo,
          platform: "darwin",
          pathEnv: "/bin:/usr/bin",
          lockfExists,
          spawn: () => {
            spawned = true;
          },
        }),
      (error) => error.code === "lock_unavailable",
    );
    assert.equal(spawned, false);
  }));

test("doctor detects missing configured scripts even when the runtime exists", async () =>
  withRepo(async (repo) => {
    const p = {
      ...profile,
      repositoryRoot: repo,
      boardDir: join(repo, "board"),
      ocr: {
        preview: ["node", "scripts/missing-review.mjs", "--preview"],
        review: ["node", "scripts/missing-review.mjs"],
      },
    };
    const result = doctor(p, {
      cwd: repo,
      platform: "linux",
      pathEnv: dirname(process.execPath),
      env: {},
    });
    assert.equal(result.checks.ocr_commands, false);
    const runtimeOnly = doctor(
      {
        ...p,
        ocr: {
          preview: ["node", "--version"],
          review: ["node", "--version"],
        },
      },
      {
        cwd: repo,
        platform: "linux",
        pathEnv: dirname(process.execPath),
        env: {},
      },
    );
    assert.equal(runtimeOnly.checks.ocr_commands, true);
  }));
