import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  symlinkSync,
  readdirSync,
  linkSync,
  unlinkSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import {
  prepareDelegateReview,
  prepareCodexAttestation,
  assembleCodexAttestation,
  verifyDelegateReview,
  writeDelegateAggregate,
} from "../scripts/delegate-review.mjs";
import { fingerprint } from "../scripts/review-lib.mjs";
import {
  cleanupDelegateFixture,
  groupReport,
  makeDelegateFixture,
  makeDelegateProof,
  nativeReports,
  prepareDelegateFixture,
} from "./delegate-fixture.mjs";

const temporary = [];
afterEach(() => {
  for (const fixture of temporary.splice(0)) cleanupDelegateFixture(fixture);
});
function fixture(...args) {
  const value = makeDelegateFixture(...args);
  temporary.push(value);
  return value;
}
function aggregateWithNativeEvidence(f, result, nativeEvidence) {
  const groupPath = join(result.artifactRoot, "group-1.json");
  writeFileSync(groupPath, JSON.stringify(groupReport(result)), {
    mode: 0o600,
  });
  return writeDelegateAggregate({
    requestPath: result.requestPath,
    groups: [groupPath],
    nativeEvidence,
  });
}
function verifyFixtureProof(f, result, aggregate) {
  return verifyDelegateReview({
    root: f.root,
    reportPath: aggregate.reportPath,
    authorizationPath: result.authorizationPath,
    range: { base: f.base, head: f.head },
    inputSha256: f.inputSha256,
    ocrBinary: f.ocrBinary,
  });
}

function codexAttestation(result, overrides = {}) {
  const group = groupReport(result);
  delete group.fileSha256Before;
  delete group.fileSha256After;
  delete group.inputSha256Before;
  delete group.inputSha256After;
  delete group.reviewerModel;
  delete group.agentId;
  return {
    ...group,
    sourceUnchanged: true,
    ...overrides,
  };
}

function assembleFixtureAttestation(f, result, value, options = {}) {
  const bytes = Buffer.from(JSON.stringify(value, null, 0));
  return assembleCodexAttestation({
    requestPath: result.requestPath,
    requestSha256: result.requestSha256,
    attestationBytes: bytes,
    reviewerIdentity: {
      model: "gpt-6-luna",
      threadId: "codex-thread-315",
      agentId: "explicit-luna-worker-1",
      ...options.reviewerIdentity,
    },
    authorizationPath: result.authorizationPath,
    nativeEvidence: nativeReports(f),
    ocrBinary: f.ocrBinary,
  });
}

function authorizePrimary(f, reviewMode = "primary") {
  const authorization = JSON.parse(readFileSync(f.authorizationPath, "utf8"));
  authorization.reviewMode = reviewMode;
  if (reviewMode === "primary")
    authorization.reviewLimits = {
      maxMinutes: 20,
      maxRequests: 50,
      maxContextChars: 200000,
    };
  writeFileSync(f.authorizationPath, JSON.stringify(authorization), {
    mode: 0o600,
  });
}

function primaryAggregate(f, result) {
  const groupPath = join(result.artifactRoot, "group-primary.json");
  const group = groupReport(result);
  group.nativeCommentDispositions = [];
  writeFileSync(groupPath, JSON.stringify(group), { mode: 0o600 });
  return writeDelegateAggregate({
    requestPath: result.requestPath,
    groups: [groupPath],
    nativeEvidence: [],
  });
}

function legacyRecoveryProof(f) {
  const { result } = prepareDelegateFixture(f);
  const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
  delete request.reviewMode;
  delete request.reviewLimits;
  const requestBytes = Buffer.from(JSON.stringify(request));
  writeFileSync(result.requestPath, requestBytes, { mode: 0o600 });
  result.requestSha256 = createHash("sha256")
    .update(requestBytes)
    .digest("hex");
  const groupPath = join(result.artifactRoot, "group-legacy.json");
  writeFileSync(groupPath, JSON.stringify(groupReport(result)), {
    mode: 0o600,
  });
  const aggregate = writeDelegateAggregate({
    requestPath: result.requestPath,
    groups: [groupPath],
    nativeEvidence: nativeReports(f),
  });
  return { result, aggregate };
}

describe("provider-free explicit OCR delegate proof", () => {
  it("prepares request-specific Codex schema and assembles raw output through the existing verifier", () => {
    const f = fixture();
    const { result } = prepareDelegateFixture(f);
    const prepared = prepareCodexAttestation({
      requestPath: result.requestPath,
      ocrBinary: f.ocrBinary,
    });
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    assert.equal(
      prepared.schema.properties.requestSha256.const,
      result.requestSha256,
    );
    assert.equal(prepared.schema.properties.schemaVersion.type, "integer");
    assert.equal(prepared.schema.properties.kind.type, "string");
    assert.equal(prepared.schema.properties.status.type, "string");
    assert.equal(
      prepared.schema.properties.status.enum.includes("incomplete"),
      true,
    );
    assert.equal(
      Object.hasOwn(prepared.schema.properties, "reviewerModel"),
      false,
    );
    assert.equal(Object.hasOwn(prepared.schema.properties, "threadId"), false);
    assert.equal(Object.hasOwn(prepared.schema.properties, "agentId"), false);
    assert.equal(
      Object.hasOwn(prepared.schema.properties.selectedPaths, "uniqueItems"),
      false,
    );
    assert.equal(
      Object.hasOwn(
        prepared.schema.properties.excludedPathsReviewed,
        "uniqueItems",
      ),
      false,
    );
    assert.deepEqual(prepared.schema.properties.selectedPaths.items.enum, [
      "src/app.mjs",
    ]);
    assert.deepEqual(
      prepared.schema.properties.excludedPathsReviewed.items.enum,
      ["README.md"],
    );
    assert.equal(prepared.schema.properties.selectedPaths.minItems, 0);
    assert.equal(prepared.schema.properties.selectedPaths.maxItems, 1);
    assert.equal(prepared.schema.properties.sourceUnchanged.type, "boolean");
    assert.equal(
      prepared.schema.properties.findings.items.additionalProperties,
      false,
    );
    assert.deepEqual(prepared.schema.properties.findings.items.required, [
      "path",
      "line",
      "severity",
      "message",
    ]);
    assert.ok(prepared.prompt.includes(result.requestPath));
    for (const ref of [request.preview, request.rules, request.context])
      assert.ok(prepared.prompt.includes(join(result.artifactRoot, ref.path)));
    assert.deepEqual(prepared.nativeEvidencePaths, [
      `native-wrapper-${result.requestSha256}.json`,
      `native-raw-${result.requestSha256}.json`,
    ]);
    const raw = Buffer.from(JSON.stringify(codexAttestation(result)));
    const assembled = assembleCodexAttestation({
      requestPath: result.requestPath,
      requestSha256: prepared.requestSha256,
      attestationBytes: raw,
      reviewerIdentity: {
        model: "gpt-6-luna",
        threadId: "codex-thread-315",
        agentId: "explicit-luna-worker-1",
      },
      authorizationPath: result.authorizationPath,
      nativeEvidence: nativeReports(f),
      ocrBinary: f.ocrBinary,
    });
    assert.equal(assembled.proof.status, "clean");
    assert.equal(assembled.proof.nativeAcceptance, false);
    assert.deepEqual(
      readFileSync(assembled.attestationPath),
      raw,
      "the original Codex bytes are retained without serialization",
    );
    assert.equal(
      assembled.attestationSha256,
      createHash("sha256").update(raw).digest("hex"),
    );
    const group = JSON.parse(readFileSync(assembled.groupPath, "utf8"));
    assert.equal(group.reviewerAttestation.sha256, assembled.attestationSha256);
    assert.equal(group.sourceUnchanged, true);
    assert.equal(group.threadId, "codex-thread-315");
    assert.deepEqual(group.fileSha256Before, group.fileSha256After);
    assert.equal(group.inputSha256Before, request.inputSha256);
    assert.equal(group.inputSha256After, request.inputSha256);
    assert.deepEqual(
      group.fileSha256Before.map((item) => item.path),
      [
        ...request.selected.map((item) => item.path),
        ...request.excluded.map((item) => item.path),
      ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    const aggregateReport = JSON.parse(
      readFileSync(assembled.aggregate.reportPath, "utf8"),
    );
    assert.deepEqual(
      aggregateReport.nativeEvidence.map((item) => item.path.split("/").at(-1)),
      prepared.nativeEvidencePaths,
    );
  });

  it("rejects a schema from an earlier request even when the source range is unchanged", () => {
    const f = fixture();
    const { result: oldResult } = prepareDelegateFixture(f);
    const oldSchema = prepareCodexAttestation({
      requestPath: oldResult.requestPath,
      ocrBinary: f.ocrBinary,
    });
    writeFileSync(f.contextPath, "A materially updated frozen review brief.\n");
    const newResult = prepareDelegateReview({
      root: f.root,
      from: f.base,
      to: f.head,
      authorizationPath: f.authorizationPath,
      contextPath: f.contextPath,
      ocrBinary: f.ocrBinary,
    });
    assert.notEqual(newResult.requestSha256, oldSchema.requestSha256);
    assert.throws(
      () =>
        assembleCodexAttestation({
          requestPath: newResult.requestPath,
          requestSha256: oldSchema.requestSha256,
          attestationBytes: Buffer.from(
            JSON.stringify(codexAttestation(oldResult)),
          ),
          reviewerIdentity: {
            model: "gpt-6-luna",
            threadId: "codex-thread-315",
            agentId: "explicit-luna-worker-1",
          },
          authorizationPath: newResult.authorizationPath,
        }),
      /does not match the frozen request/,
    );
  });

  it("rejects changed source after Codex attestation preparation", () => {
    const f = fixture();
    const { result } = prepareDelegateFixture(f);
    prepareCodexAttestation({
      requestPath: result.requestPath,
      ocrBinary: f.ocrBinary,
    });
    writeFileSync(
      join(f.root, "src/app.mjs"),
      "export const value = 'changed';\n",
    );
    assert.throws(
      () => assembleFixtureAttestation(f, result, codexAttestation(result)),
      /clean committed checkout/,
    );
  });

  it("requires host-selected model, thread, and agent identity", () => {
    const f = fixture();
    const { result } = prepareDelegateFixture(f);
    const value = codexAttestation(result);
    assert.throws(
      () =>
        assembleFixtureAttestation(f, result, value, {
          reviewerIdentity: { model: "gpt-6-sol" },
        }),
      /Host-selected Codex reviewer/,
    );
    assert.throws(
      () =>
        assembleFixtureAttestation(f, result, value, {
          reviewerIdentity: {
            model: "gpt-6-luna",
            threadId: "thread",
            agentId: "",
          },
        }),
      /Host-selected Codex reviewer/,
    );
    assert.throws(
      () =>
        assembleFixtureAttestation(f, result, value, {
          reviewerIdentity: {
            model: "gpt-6-luna",
            threadId: "",
            agentId: "worker",
          },
        }),
      /Host-selected Codex reviewer/,
    );
    assert.throws(
      () =>
        assembleCodexAttestation({
          requestPath: result.requestPath,
          requestSha256: "0".repeat(64),
          attestationBytes: Buffer.from(JSON.stringify(value)),
          reviewerIdentity: {
            model: "gpt-6-luna",
            threadId: "codex-thread-315",
            agentId: "explicit-luna-worker-1",
          },
          authorizationPath: result.authorizationPath,
          nativeEvidence: nativeReports(f),
          ocrBinary: f.ocrBinary,
        }),
      /does not match the frozen request/,
    );
    assert.throws(
      () =>
        assembleCodexAttestation({
          requestPath: result.requestPath,
          requestSha256: result.requestSha256,
          attestationBytes: Buffer.from("not JSON"),
          reviewerIdentity: {
            model: "gpt-6-luna",
            threadId: "codex-thread-315",
            agentId: "explicit-luna-worker-1",
          },
          authorizationPath: result.authorizationPath,
          nativeEvidence: nativeReports(f),
          ocrBinary: f.ocrBinary,
        }),
      /not valid JSON/,
    );
  });

  it("refuses incomplete coverage, duplicate paths, findings, and absent native dispositions", () => {
    const cases = [
      [({ base }) => ({ ...base, selectedPaths: [] }), /exact frozen coverage/],
      [
        ({ base }) => ({
          ...base,
          selectedPaths: ["src/app.mjs", "src/app.mjs"],
        }),
        /exact frozen coverage/,
      ],
      [
        ({ base }) => ({ ...base, findings: [{ title: "finding" }] }),
        /complete judgments/,
      ],
      [
        ({ base }) => ({ ...base, sourceUnchanged: false }),
        /complete judgments/,
      ],
      [
        ({ base }) => ({ ...base, nativeCommentDispositions: [] }),
        /native comment|disposition/i,
      ],
      [
        ({ base }) => ({
          ...base,
          nativeCommentDispositions: [
            ...base.nativeCommentDispositions,
            base.nativeCommentDispositions[0],
          ],
        }),
        /duplicated/,
      ],
    ];
    for (const [makeValue, expected] of cases) {
      const f = fixture();
      const { result } = prepareDelegateFixture(f);
      assert.throws(
        () =>
          assembleFixtureAttestation(
            f,
            result,
            makeValue({ base: codexAttestation(result) }),
          ),
        expected,
      );
    }
  });

  it("allows honest incomplete partial coverage in the schema but never assembles it", () => {
    const f = fixture();
    const { result } = prepareDelegateFixture(f);
    const prepared = prepareCodexAttestation({
      requestPath: result.requestPath,
      ocrBinary: f.ocrBinary,
    });
    const partial = codexAttestation(result, {
      status: "incomplete",
      selectedPaths: [],
      excludedPathsReviewed: [],
      sourceUnchanged: false,
      failed: 1,
    });
    assert.equal(prepared.schema.properties.selectedPaths.minItems, 0);
    assert.equal(prepared.schema.properties.excludedPathsReviewed.minItems, 0);
    assert.equal(partial.selectedPaths.length, 0);
    assert.throws(
      () => assembleFixtureAttestation(f, result, partial),
      /status|malformed|incomplete/i,
    );
  });

  it("uses a typed empty excluded-path item schema when no files are excluded", () => {
    const f = fixture();
    f.git("checkout", f.base, "--", "README.md");
    f.git("add", "README.md");
    f.git("commit", "--amend", "-qm", "change");
    f.head = f.git("rev-parse", "HEAD");
    f.inputSha256 = fingerprint(f.root);
    const authorization = JSON.parse(readFileSync(f.authorizationPath, "utf8"));
    authorization.range.head = f.head;
    authorization.inputSha256 = f.inputSha256;
    writeFileSync(f.authorizationPath, JSON.stringify(authorization), {
      mode: 0o600,
    });
    const ocrScript = readFileSync(f.ocrBinary, "utf8").replace(
      /if\(args\[1\]==="preview"\).*;\n/,
      'if(args[1]==="preview")process.stdout.write(JSON.stringify({schema_version:"1",mode:"range",repository:root,from,to,merge_base:from,total_files:selected.length,reviewable_count:selected.length,excluded_count:0,total_insertions:selected.length,total_deletions:selected.length,reviewable_files:selected.map(path=>({path,status:"modified",insertions:1,deletions:1})),excluded_files:[]},null,2)+"\\n");\n',
    );
    writeFileSync(f.ocrBinary, ocrScript, { mode: 0o700 });
    const { result } = prepareDelegateFixture(f);
    const prepared = prepareCodexAttestation({
      requestPath: result.requestPath,
      ocrBinary: f.ocrBinary,
    });
    const excluded = prepared.schema.properties.excludedPathsReviewed;
    assert.equal(excluded.maxItems, 0);
    assert.equal(excluded.items.type, "string");
    assert.equal(Object.hasOwn(excluded.items, "enum"), false);
    assert.equal(Object.hasOwn(excluded, "uniqueItems"), false);
  });

  it("binds an initialized gitlink and refuses dirty or mismatched submodule source", () => {
    const f = fixture(".ocr-review", ["src/app.mjs", "vendor/library"]);
    authorizePrimary(f);
    const submodule = join(f.root, "vendor/library");
    unlinkSync(submodule);
    mkdirSync(submodule);
    const subgit = (...args) =>
      execFileSync("git", args, { cwd: submodule, encoding: "utf8" }).trim();
    subgit("init", "-q");
    subgit("config", "user.name", "Fixture");
    subgit("config", "user.email", "fixture@example.invalid");
    writeFileSync(join(submodule, "source.txt"), "pinned source");
    subgit("add", ".");
    subgit("commit", "-qm", "upstream");
    const pin = subgit("rev-parse", "HEAD");
    f.git("update-index", "--cacheinfo", "160000", pin, "vendor/library");
    f.git("commit", "-qm", "pin provider");
    f.head = f.git("rev-parse", "HEAD");
    const refreshAuthorization = () => {
      f.inputSha256 = fingerprint(f.root);
      const auth = JSON.parse(readFileSync(f.authorizationPath, "utf8"));
      auth.range.head = f.head;
      auth.inputSha256 = f.inputSha256;
      writeFileSync(f.authorizationPath, JSON.stringify(auth), { mode: 0o600 });
    };
    refreshAuthorization();
    const { result } = prepareDelegateFixture(f);
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    const entry = request.selected.find(
      (entry) => entry.path === "vendor/library",
    );
    assert.equal(
      entry.contentSha256,
      createHash("sha256")
        .update(`${f.git("ls-tree", f.head, "--", "vendor/library")}\n`)
        .digest("hex"),
    );
    writeFileSync(join(submodule, "source.txt"), "dirty source");
    refreshAuthorization();
    assert.throws(() => prepareDelegateFixture(f), /clean committed checkout/);
    subgit("add", ".");
    subgit("commit", "-qm", "unreviewed upstream");
    refreshAuthorization();
    assert.throws(() => prepareDelegateFixture(f), /clean committed checkout/);
  });
  it("binds a deleted regular file to its base content and current diff", () => {
    const f = fixture();
    authorizePrimary(f);
    f.git("rm", "src/app.mjs");
    f.git("commit", "-qm", "delete old source");
    f.head = f.git("rev-parse", "HEAD");
    f.inputSha256 = fingerprint(f.root);
    const authorization = JSON.parse(readFileSync(f.authorizationPath, "utf8"));
    authorization.range.head = f.head;
    authorization.inputSha256 = f.inputSha256;
    writeFileSync(f.authorizationPath, JSON.stringify(authorization), {
      mode: 0o600,
    });

    const result = prepareDelegateReview({
      root: f.root,
      from: f.base,
      to: f.head,
      authorizationPath: f.authorizationPath,
      contextPath: f.contextPath,
      ocrBinary: f.ocrBinary,
    });
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    const deleted = request.selected.find(
      (item) => item.path === "src/app.mjs",
    );
    assert.ok(deleted);
    assert.equal(
      deleted.contentSha256,
      createHash("sha256")
        .update(
          execFileSync("git", ["show", `${f.base}:src/app.mjs`], {
            cwd: f.root,
          }),
        )
        .digest("hex"),
    );
    const aggregate = primaryAggregate(f, result);
    assert.equal(verifyFixtureProof(f, result, aggregate).status, "clean");
  });

  it("rejects a missing checkout file that still exists at HEAD", () => {
    const f = fixture();
    authorizePrimary(f);
    unlinkSync(join(f.root, "src/app.mjs"));
    f.inputSha256 = fingerprint(f.root);
    const authorization = JSON.parse(readFileSync(f.authorizationPath, "utf8"));
    authorization.inputSha256 = f.inputSha256;
    writeFileSync(f.authorizationPath, JSON.stringify(authorization), {
      mode: 0o600,
    });
    assert.throws(
      () =>
        prepareDelegateReview({
          root: f.root,
          from: f.base,
          to: f.head,
          authorizationPath: f.authorizationPath,
          contextPath: f.contextPath,
          ocrBinary: f.ocrBinary,
        }),
      /clean committed checkout/,
    );
  });

  it("accepts explicitly authorized primary Luna review without native attempts", () => {
    const f = fixture();
    authorizePrimary(f);
    const result = prepareDelegateReview({
      root: f.root,
      from: f.base,
      to: f.head,
      authorizationPath: f.authorizationPath,
      contextPath: f.contextPath,
      ocrBinary: f.ocrBinary,
    });
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    assert.equal(request.reviewMode, "primary");
    assert.deepEqual(request.reviewLimits, {
      maxMinutes: 20,
      maxRequests: 50,
      maxContextChars: 200000,
    });
    const aggregate = primaryAggregate(f, result);
    const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
    assert.equal(report.reviewMode, "primary");
    assert.deepEqual(report.reviewLimits, request.reviewLimits);
    assert.deepEqual(report.nativeEvidence, []);
    assert.equal(
      verifyFixtureProof(f, result, aggregate).nativeAcceptance,
      false,
    );
  });

  it("retains and validates native provenance supplied in primary mode", () => {
    const f = fixture();
    authorizePrimary(f);
    const result = prepareDelegateReview({
      root: f.root,
      from: f.base,
      to: f.head,
      authorizationPath: f.authorizationPath,
      contextPath: f.contextPath,
      ocrBinary: f.ocrBinary,
    });
    const aggregate = aggregateWithNativeEvidence(f, result, nativeReports(f));
    const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
    assert.equal(report.reviewMode, "primary");
    assert.deepEqual(
      report.nativeEvidence.map((item) => item.role),
      ["wrapper", "raw"],
    );
    assert.equal(verifyFixtureProof(f, result, aggregate).status, "clean");
  });

  it("rejects unknown review modes and out-of-range authorized limits", () => {
    for (const [mode, limit] of [
      ["fast", undefined],
      ["primary", { maxRequests: 51 }],
    ]) {
      const f = fixture();
      authorizePrimary(f, mode);
      const authorization = JSON.parse(
        readFileSync(f.authorizationPath, "utf8"),
      );
      if (limit) authorization.reviewLimits = limit;
      writeFileSync(f.authorizationPath, JSON.stringify(authorization), {
        mode: 0o600,
      });
      assert.throws(
        () =>
          prepareDelegateReview({
            root: f.root,
            from: f.base,
            to: f.head,
            authorizationPath: f.authorizationPath,
            contextPath: f.contextPath,
            ocrBinary: f.ocrBinary,
          }),
        /reviewMode must be primary or recovery|reviewLimits are malformed or out of bounds/,
      );
    }
  });

  it("binds the aggregate mode and limits to the frozen authorization", () => {
    const f = fixture();
    authorizePrimary(f);
    const result = prepareDelegateReview({
      root: f.root,
      from: f.base,
      to: f.head,
      authorizationPath: f.authorizationPath,
      contextPath: f.contextPath,
      ocrBinary: f.ocrBinary,
    });
    const aggregate = primaryAggregate(f, result);
    const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
    report.reviewMode = "recovery";
    report.reviewLimits.maxRequests = 49;
    writeFileSync(aggregate.reportPath, JSON.stringify(report), {
      mode: 0o600,
    });
    assert.throws(
      () => verifyFixtureProof(f, result, aggregate),
      /Delegate request does not match the current source and committed range|Delegate request reviewMode is missing or invalid|Delegate aggregate is not a clean separate-review proof|Delegate request mode or reviewLimits differ from its frozen authorization/,
    );

    const recoveryFixture = fixture();
    const recovery = makeDelegateProof(recoveryFixture);
    const recoveryReport = JSON.parse(
      readFileSync(recovery.aggregate.reportPath, "utf8"),
    );
    recoveryReport.reviewMode = "primary";
    writeFileSync(
      recovery.aggregate.reportPath,
      JSON.stringify(recoveryReport),
      { mode: 0o600 },
    );
    assert.throws(
      () =>
        verifyFixtureProof(
          recoveryFixture,
          recovery.result,
          recovery.aggregate,
        ),
      /Delegate request does not match the current source and committed range|Delegate request reviewMode is missing or invalid|Delegate aggregate is not a clean separate-review proof|Delegate request mode or reviewLimits differ from its frozen authorization/,
    );
  });

  it("keeps legacy recovery mode dependent on native wrapper and raw evidence", () => {
    const f = fixture();
    const result = prepareDelegateFixture(f).result;
    const groupPath = join(result.artifactRoot, "group-recovery.json");
    writeFileSync(groupPath, JSON.stringify(groupReport(result)), {
      mode: 0o600,
    });
    assert.throws(
      () =>
        writeDelegateAggregate({
          requestPath: result.requestPath,
          groups: [groupPath],
          nativeEvidence: [],
        }),
      /Native wrapper and raw OCR references are required as provenance/,
    );
  });

  it("accepts legacy request and aggregate artifacts with no mode or limits", () => {
    const f = fixture();
    const { result, aggregate } = legacyRecoveryProof(f);
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
    assert.equal("reviewMode" in request, false);
    assert.equal("reviewLimits" in request, false);
    assert.equal("reviewMode" in report, false);
    assert.equal("reviewLimits" in report, false);
    assert.equal(verifyFixtureProof(f, result, aggregate).status, "clean");
  });

  it("rejects primary proofs when an explicit request or aggregate mode is removed", () => {
    for (const target of ["request", "aggregate"]) {
      const f = fixture();
      authorizePrimary(f);
      const result = prepareDelegateReview({
        root: f.root,
        from: f.base,
        to: f.head,
        authorizationPath: f.authorizationPath,
        contextPath: f.contextPath,
        ocrBinary: f.ocrBinary,
      });
      const aggregate = primaryAggregate(f, result);
      if (target === "aggregate") {
        const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
        delete report.reviewMode;
        writeFileSync(aggregate.reportPath, JSON.stringify(report), {
          mode: 0o600,
        });
      } else {
        const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
        delete request.reviewMode;
        const bytes = Buffer.from(JSON.stringify(request));
        writeFileSync(result.requestPath, bytes, { mode: 0o600 });
        const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
        report.request.sha256 = createHash("sha256")
          .update(bytes)
          .digest("hex");
        const groupPath = join(aggregate.artifactRoot, report.groups[0].path);
        const group = JSON.parse(readFileSync(groupPath, "utf8"));
        group.requestSha256 = report.request.sha256;
        const groupBytes = Buffer.from(JSON.stringify(group));
        writeFileSync(groupPath, groupBytes, { mode: 0o600 });
        report.groups[0].sha256 = createHash("sha256")
          .update(groupBytes)
          .digest("hex");
        writeFileSync(aggregate.reportPath, JSON.stringify(report), {
          mode: 0o600,
        });
      }
      assert.throws(
        () => verifyFixtureProof(f, result, aggregate),
        /reviewMode|mode and reviewLimits|source and committed range/,
      );
    }
  });

  it("uses the reusable .ocr-review default outside Lantern", () => {
    const f = fixture(".ocr-review");
    const result = prepareDelegateReview({
      root: f.root,
      from: f.base,
      to: f.head,
      authorizationPath: f.authorizationPath,
      contextPath: f.contextPath,
      ocrBinary: f.ocrBinary,
    });
    assert.equal(existsSync(join(f.root, ".lantern-dev")), false);
    assert.ok(result.requestPath.startsWith(join(f.root, ".ocr-review") + "/"));
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    assert.notEqual(
      readFileSync(result.contextPath, "utf8"),
      JSON.parse(readFileSync(result.authorizationPath, "utf8"))
        .userInstruction,
    );
    assert.equal(
      request.context.sha256,
      createHash("sha256")
        .update(readFileSync(result.contextPath))
        .digest("hex"),
    );
  });

  it("rejects oversized background context from its file metadata", () => {
    const f = fixture();
    writeFileSync(f.contextPath, Buffer.alloc(16 * 1024 + 1), { mode: 0o600 });
    assert.throws(
      () =>
        prepareDelegateReview({
          root: f.root,
          from: f.base,
          to: f.head,
          authorizationPath: f.authorizationPath,
          contextPath: f.contextPath,
          ocrBinary: f.ocrBinary,
        }),
      /Background context must be nonempty and within the 16 KiB bound/,
    );
  });

  it("rejects whitespace-only context before writing artifacts", () => {
    const f = fixture();
    writeFileSync(f.contextPath, "  \n\t ", { mode: 0o600 });
    const before = readdirSync(join(f.root, ".ocr-review"));
    assert.throws(
      () =>
        prepareDelegateReview({
          root: f.root,
          from: f.base,
          to: f.head,
          authorizationPath: f.authorizationPath,
          contextPath: f.contextPath,
          ocrBinary: f.ocrBinary,
        }),
      /Background context must contain non-whitespace text and be within the 16 KiB bound/,
    );
    assert.deepEqual(readdirSync(join(f.root, ".ocr-review")), before);
  });

  it("rejects the authorization file as context before writing artifacts", () => {
    for (const hardlink of [false, true]) {
      const f = fixture();
      const contextPath = hardlink
        ? join(f.root, ".test-input/authorization-hardlink.json")
        : f.authorizationPath;
      if (hardlink) linkSync(f.authorizationPath, contextPath);
      const before = readdirSync(join(f.root, ".ocr-review"));
      assert.throws(
        () =>
          prepareDelegateReview({
            root: f.root,
            from: f.base,
            to: f.head,
            authorizationPath: f.authorizationPath,
            contextPath,
            ocrBinary: f.ocrBinary,
          }),
        /Authorization and background context must be separate files/,
      );
      assert.deepEqual(readdirSync(join(f.root, ".ocr-review")), before);
    }
  });

  it("passes leading-hyphen source paths after the rule command separator", () => {
    const f = fixture(".ocr-review", "--source.mjs");
    const result = prepareDelegateReview({
      root: f.root,
      from: f.base,
      to: f.head,
      authorizationPath: f.authorizationPath,
      contextPath: f.contextPath,
      ocrBinary: f.ocrBinary,
    });
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    assert.deepEqual(
      request.selected.map((item) => item.path),
      ["--source.mjs"],
    );
  });

  it("prepares official artifacts and verifies exact selected and excluded coverage", async () => {
    const f = fixture();
    const { result, aggregate } = makeDelegateProof(f);
    assert.equal(result.selected, 1);
    assert.equal(result.excluded, 1);
    const proof = verifyDelegateReview({
      root: f.root,
      reportPath: aggregate.reportPath,
      authorizationPath: result.authorizationPath,
      range: { base: f.base, head: f.head },
      inputSha256: f.inputSha256,
      ocrBinary: f.ocrBinary,
    });
    assert.deepEqual(
      {
        status: proof.status,
        lane: proof.lane,
        nativeAcceptance: proof.nativeAcceptance,
        selected: proof.selected,
        excludedInspected: proof.excludedInspected,
      },
      {
        status: "clean",
        lane: "ocr-delegate-luna",
        nativeAcceptance: false,
        selected: 1,
        excludedInspected: 1,
      },
    );
    assert.match(proof.evidenceSha256, /^[a-f0-9]{64}$/);
    const aggregateValue = JSON.parse(
      readFileSync(aggregate.reportPath, "utf8"),
    );
    assert.deepEqual(
      aggregateValue.nativeEvidence.map((item) => item.identity),
      [
        {
          kind: "ocr-review",
          range: { base: f.base, head: f.head },
          sessionId: "native-session",
          status: "findings",
          selected: 1,
          findings: 1,
        },
        {
          kind: "ocr-review-raw",
          range: { base: f.base, head: f.head },
          sessionId: "native-session",
          status: "findings",
          selected: 1,
          findings: 1,
          commentCount: 1,
          paths: [
            { path: "src/app.mjs", fingerprint: "native-file-fingerprint" },
          ],
        },
      ],
    );
  });

  it("verifies mixed-case paths in deterministic ordinal order", () => {
    const f = fixture(".ocr-review", [
      "src/identifiers.ts",
      "src/OperatorRoadmap.ts",
    ]);
    const { result, aggregate } = makeDelegateProof(f);
    const proof = verifyDelegateReview({
      root: f.root,
      reportPath: aggregate.reportPath,
      authorizationPath: result.authorizationPath,
      range: { base: f.base, head: f.head },
      inputSha256: f.inputSha256,
      ocrBinary: f.ocrBinary,
    });
    assert.equal(proof.status, "clean");
    assert.equal(proof.selected, 2);
  });

  it("shell-quotes the native command path arguments", () => {
    const f = fixture();
    const artifactRoot = join(
      f.root,
      ".ocr-review/with space's $((1+1)) artifacts",
    );
    const result = prepareDelegateReview({
      root: f.root,
      from: f.base,
      to: f.head,
      authorizationPath: f.authorizationPath,
      contextPath: f.contextPath,
      artifactRoot,
      ocrBinary: f.ocrBinary,
    });
    const fakeNode = join(f.root, ".test-input/node");
    writeFileSync(fakeNode, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n", {
      mode: 0o700,
    });
    chmodSync(fakeNode, 0o700);
    const output = execFileSync("sh", ["-c", result.nativeCommand], {
      cwd: f.root,
      env: {
        ...process.env,
        PATH: `${join(f.root, ".test-input")}:${process.env.PATH ?? ""}`,
      },
      encoding: "utf8",
    });
    const args = output.trimEnd().split("\n");
    const authorizationIndex = args.indexOf("--delegate-authorization");
    const reportIndex = args.indexOf("--review-report");
    assert.equal(args[authorizationIndex + 1], result.authorizationPath);
    assert.equal(args[reportIndex + 1], "<aggregate-report>");
  });

  it("writes repeatable aggregates without changing earlier native copies", () => {
    const f = fixture();
    const { result } = prepareDelegateFixture(f);
    const native = nativeReports(f);
    const first = aggregateWithNativeEvidence(f, result, native);
    const firstReport = JSON.parse(readFileSync(first.reportPath, "utf8"));
    const firstCopies = firstReport.nativeEvidence.map((item) => ({
      path: join(first.artifactRoot, item.path),
      bytes: readFileSync(join(first.artifactRoot, item.path)),
    }));
    const second = aggregateWithNativeEvidence(f, result, native);
    const secondReport = JSON.parse(readFileSync(second.reportPath, "utf8"));
    assert.notEqual(first.reportPath, second.reportPath);
    assert.deepEqual(
      firstReport.nativeEvidence.map((item) => item.path),
      secondReport.nativeEvidence.map((item) => item.path),
    );
    for (const item of firstCopies)
      assert.deepEqual(readFileSync(item.path), item.bytes);
    assert.equal(verifyFixtureProof(f, result, first).status, "clean");
    assert.equal(verifyFixtureProof(f, result, second).status, "clean");
  });

  it("rejects a clean zero-findings wrapper when raw OCR retains findings", () => {
    for (const findings of [0, undefined]) {
      const f = fixture();
      const { result } = prepareDelegateFixture(f);
      const native = nativeReports(f);
      const wrapper = JSON.parse(readFileSync(native[0].path, "utf8"));
      wrapper.result.status = "clean";
      if (findings === undefined) delete wrapper.result.findings;
      else wrapper.result.findings = findings;
      writeFileSync(native[0].path, JSON.stringify(wrapper), { mode: 0o600 });
      const aggregate = aggregateWithNativeEvidence(f, result, native);
      assert.throws(
        () => verifyFixtureProof(f, result, aggregate),
        findings === 0
          ? /Native wrapper and raw OCR counts disagree/
          : /Native wrapper status disagrees with classified raw OCR comments/,
      );
    }
  });

  it("rejects wrapper selected and findings counts that disagree with raw OCR", () => {
    for (const [key, value] of [
      ["selected", 2],
      ["findings", 2],
    ]) {
      const f = fixture();
      const { result } = prepareDelegateFixture(f);
      const native = nativeReports(f);
      const wrapper = JSON.parse(readFileSync(native[0].path, "utf8"));
      wrapper.result[key] = value;
      writeFileSync(native[0].path, JSON.stringify(wrapper), {
        mode: 0o600,
      });
      const aggregate = aggregateWithNativeEvidence(f, result, native);
      assert.throws(
        () => verifyFixtureProof(f, result, aggregate),
        /Native wrapper and raw OCR counts disagree/,
      );
    }
  });

  it("binds wrapper findings identity to its bytes in the aggregate", () => {
    const f = fixture();
    const { result, aggregate } = makeDelegateProof(f);
    const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
    const wrapper = report.nativeEvidence.find(
      (item) => item.role === "wrapper",
    );
    wrapper.identity.findings = 0;
    writeFileSync(aggregate.reportPath, JSON.stringify(report), {
      mode: 0o600,
    });
    assert.throws(
      () =>
        verifyDelegateReview({
          root: f.root,
          reportPath: aggregate.reportPath,
          authorizationPath: result.authorizationPath,
          range: { base: f.base, head: f.head },
          inputSha256: f.inputSha256,
          ocrBinary: f.ocrBinary,
        }),
      /Native wrapper evidence is not a native OCR wrapper report/,
    );
  });

  it("binds wrapper paths identity to its bytes in the aggregate", () => {
    const f = fixture();
    const { result, aggregate } = makeDelegateProof(f);
    const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
    report.nativeEvidence.find(
      (item) => item.role === "wrapper",
    ).identity.paths = [{ path: "src/forged.mjs", fingerprint: "forged" }];
    writeFileSync(aggregate.reportPath, JSON.stringify(report), {
      mode: 0o600,
    });
    assert.throws(
      () =>
        verifyDelegateReview({
          root: f.root,
          reportPath: aggregate.reportPath,
          authorizationPath: result.authorizationPath,
          range: { base: f.base, head: f.head },
          inputSha256: f.inputSha256,
          ocrBinary: f.ocrBinary,
        }),
      /Native wrapper evidence is not a native OCR wrapper report/,
    );
  });

  it("preserves a historical stale wrapper when its raw counts still match", () => {
    const f = fixture();
    const { result } = prepareDelegateFixture(f);
    const native = nativeReports(f);
    const wrapper = JSON.parse(readFileSync(native[0].path, "utf8"));
    wrapper.result.status = "stale";
    writeFileSync(native[0].path, JSON.stringify(wrapper), { mode: 0o600 });
    const aggregate = aggregateWithNativeEvidence(f, result, native);
    const proof = verifyDelegateReview({
      root: f.root,
      reportPath: aggregate.reportPath,
      authorizationPath: result.authorizationPath,
      range: { base: f.base, head: f.head },
      inputSha256: f.inputSha256,
      ocrBinary: f.ocrBinary,
    });
    assert.equal(proof.status, "clean");
  });

  it("rejects unsafe artifact references and malformed aggregate files", () => {
    for (const testCase of [
      {
        name: "traversal reference",
        mutate: (f, aggregate, report) => {
          report.request.path = "../outside.json";
          writeFileSync(aggregate.reportPath, JSON.stringify(report), {
            mode: 0o600,
          });
        },
        expected: /Delegate request reference is malformed/,
      },
      {
        name: "symlink reference",
        mutate: (f, aggregate, report) => {
          symlinkSync(
            report.groups[0].path,
            join(aggregate.artifactRoot, "group-link.json"),
          );
          report.groups[0].path = "group-link.json";
          writeFileSync(aggregate.reportPath, JSON.stringify(report), {
            mode: 0o600,
          });
        },
        expected: /regular non-symlink file/,
      },
      {
        name: "malformed JSON",
        mutate: (_f, aggregate) =>
          writeFileSync(aggregate.reportPath, "{", { mode: 0o600 }),
        expected: /Delegate aggregate is not valid JSON/,
      },
      {
        name: "null JSON",
        mutate: (_f, aggregate) =>
          writeFileSync(aggregate.reportPath, "null", { mode: 0o600 }),
        expected: /Delegate aggregate must be a JSON object/,
      },
      {
        name: "oversized aggregate",
        mutate: (_f, aggregate) =>
          writeFileSync(
            aggregate.reportPath,
            Buffer.alloc(8 * 1024 * 1024 + 1),
            {
              mode: 0o600,
            },
          ),
        expected: /Artifact exceeds the bounded size limit/,
      },
    ]) {
      const f = fixture();
      const { result, aggregate: initialAggregate } = makeDelegateProof(f);
      const aggregate = initialAggregate;
      const report = JSON.parse(readFileSync(aggregate.reportPath, "utf8"));
      testCase.mutate(f, aggregate, report);
      assert.throws(
        () =>
          verifyDelegateReview({
            root: f.root,
            reportPath: aggregate.reportPath,
            authorizationPath: result.authorizationPath,
            range: { base: f.base, head: f.head },
            inputSha256: f.inputSha256,
            ocrBinary: f.ocrBinary,
          }),
        testCase.expected,
        testCase.name,
      );
    }
  });

  it("detects frozen context, source, content-hash, and diff-hash drift", () => {
    for (const kind of ["context", "source", "contentSha256", "diffSha256"]) {
      const f = fixture();
      const { result } = prepareDelegateFixture(f);
      let aggregate;
      let expected;
      if (kind === "context") {
        aggregate = aggregateWithNativeEvidence(f, result, nativeReports(f));
        const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
        writeFileSync(
          join(result.artifactRoot, request.context.path),
          "changed context",
          { mode: 0o600 },
        );
        expected = /Delegate request dependency artifact hash changed/;
      } else if (kind === "source") {
        aggregate = aggregateWithNativeEvidence(f, result, nativeReports(f));
        writeFileSync(join(f.root, f.changedSources[0]), "changed source\n");
        expected = /clean committed checkout/;
      } else {
        const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
        request.selected[0][kind] = "0".repeat(64);
        writeFileSync(result.requestPath, JSON.stringify(request), {
          mode: 0o600,
        });
        result.requestSha256 = createHash("sha256")
          .update(readFileSync(result.requestPath))
          .digest("hex");
        const groupPath = join(result.artifactRoot, "group-1.json");
        writeFileSync(groupPath, JSON.stringify(groupReport(result)), {
          mode: 0o600,
        });
        const rebuilt = writeDelegateAggregate({
          requestPath: result.requestPath,
          groups: [groupPath],
          nativeEvidence: nativeReports(f),
        });
        aggregate = rebuilt;
        expected = /Current Git source changed after delegate preparation/;
      }
      assert.throws(
        () =>
          verifyDelegateReview({
            root: f.root,
            reportPath: aggregate.reportPath,
            authorizationPath: result.authorizationPath,
            range: { base: f.base, head: f.head },
            inputSha256: f.inputSha256,
            ocrBinary: f.ocrBinary,
          }),
        expected,
        kind,
      );
    }
  });

  it("rejects a frozen context hardlink to the separately supplied authorization", () => {
    const f = fixture();
    const { result } = prepareDelegateFixture(f);
    const aliasPath = join(
      result.artifactRoot,
      "authorization-context-link.json",
    );
    linkSync(result.authorizationPath, aliasPath);
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    request.context = {
      path: "authorization-context-link.json",
      sha256: createHash("sha256")
        .update(readFileSync(aliasPath))
        .digest("hex"),
    };
    writeFileSync(result.requestPath, JSON.stringify(request), { mode: 0o600 });
    result.requestSha256 = createHash("sha256")
      .update(readFileSync(result.requestPath))
      .digest("hex");
    const groupPath = join(result.artifactRoot, "group-1.json");
    writeFileSync(groupPath, JSON.stringify(groupReport(result)), {
      mode: 0o600,
    });
    const aggregate = writeDelegateAggregate({
      requestPath: result.requestPath,
      groups: [groupPath],
      nativeEvidence: nativeReports(f),
    });
    assert.throws(
      () => verifyFixtureProof(f, result, aggregate),
      /Authorization and background context must be separate files/,
    );
  });

  it("fails closed when the official preview CLI exits unsuccessfully", () => {
    const f = fixture();
    const source = readFileSync(f.ocrBinary, "utf8").replace(
      'if(args[1]==="preview")',
      'if(args[1]==="preview")process.exit(17);\nif(args[1]==="preview")',
    );
    writeFileSync(f.ocrBinary, source, { mode: 0o700 });
    chmodSync(f.ocrBinary, 0o700);
    assert.throws(
      () => prepareDelegateFixture(f),
      (error) => {
        assert.equal(error.status, 17);
        return true;
      },
    );
  });

  it("requires the separately supplied authorization and exact authorized scope", () => {
    const f = fixture();
    const { result, aggregate } = makeDelegateProof(f);
    const input = {
      root: f.root,
      reportPath: aggregate.reportPath,
      range: { base: f.base, head: f.head },
      inputSha256: f.inputSha256,
      ocrBinary: f.ocrBinary,
    };
    assert.throws(() => verifyDelegateReview(input), /authorizationPath/);
    const wrong = join(f.root, ".test-input/wrong-authorization.json");
    writeFileSync(wrong, readFileSync(f.authorizationPath), { mode: 0o600 });
    assert.throws(
      () => verifyDelegateReview({ ...input, authorizationPath: wrong }),
      /Separate authorization path/,
    );
    const changed = JSON.parse(readFileSync(f.authorizationPath, "utf8"));
    changed.root = "/another/repository";
    writeFileSync(wrong, JSON.stringify(changed), { mode: 0o600 });
    assert.throws(
      () => verifyDelegateReview({ ...input, authorizationPath: wrong }),
      /Separate authorization path/,
    );
    assert.notEqual(result.authorizationPath, f.authorizationPath);
  });

  it("rejects an authorization with a mismatched user, model, range, or input hash", () => {
    for (const [key, value] of [
      ["authority", "operator"],
      ["reviewerModel", "gpt-6.1-sol"],
      ["inputSha256", "0".repeat(64)],
    ]) {
      const f = fixture();
      const auth = JSON.parse(readFileSync(f.authorizationPath, "utf8"));
      auth[key] = value;
      writeFileSync(f.authorizationPath, JSON.stringify(auth), { mode: 0o600 });
      assert.throws(
        () =>
          prepareDelegateReview({
            root: f.root,
            from: f.base,
            to: f.head,
            authorizationPath: f.authorizationPath,
            ocrBinary: f.ocrBinary,
          }),
        /Separate user authorization/,
      );
    }
    const f = fixture();
    const auth = JSON.parse(readFileSync(f.authorizationPath, "utf8"));
    auth.range.base = f.head;
    writeFileSync(f.authorizationPath, JSON.stringify(auth), { mode: 0o600 });
    assert.throws(
      () =>
        prepareDelegateReview({
          root: f.root,
          from: f.base,
          to: f.head,
          authorizationPath: f.authorizationPath,
          contextPath: f.contextPath,
          ocrBinary: f.ocrBinary,
        }),
      /Separate user authorization/,
    );
  });

  it("refuses malformed counters, findings, omitted paths, and overlapping groups", () => {
    const mutations = [
      {
        name: "missing failed counter",
        apply: (value) => (value.failed = undefined),
        expected: /missing clean, exact-count proof/,
      },
      {
        name: "nonzero waived counter",
        apply: (value) => (value.waived = 1),
        expected: /missing clean, exact-count proof/,
      },
      {
        name: "malformed tool failure counter",
        apply: (value) => (value.toolFailures = "0"),
        expected: /missing clean, exact-count proof/,
      },
      {
        name: "reported finding",
        apply: (value) => value.findings.push({ severity: "low" }),
        expected: /missing clean, exact-count proof/,
      },
      {
        name: "omitted excluded path",
        apply: (value) => (value.excludedPathsReviewed = []),
        expected: /does not match the official preview path list exactly/,
      },
      {
        name: "unexpected selected path",
        apply: (value) => value.selectedPaths.push("README.md"),
        expected: /unexpected or overlapping paths/,
      },
    ];
    for (const { name, apply, expected } of mutations) {
      const f = fixture();
      const { result } = prepareDelegateFixture(f);
      const groupPath = join(result.artifactRoot, "group-1.json");
      const group = groupReport(result);
      apply(group);
      writeFileSync(groupPath, JSON.stringify(group), { mode: 0o600 });
      const aggregate = writeDelegateAggregate({
        requestPath: result.requestPath,
        groups: [groupPath],
        nativeEvidence: nativeReports(f),
      });
      assert.throws(
        () =>
          verifyDelegateReview({
            root: f.root,
            reportPath: aggregate.reportPath,
            authorizationPath: result.authorizationPath,
            range: { base: f.base, head: f.head },
            inputSha256: f.inputSha256,
            ocrBinary: f.ocrBinary,
          }),
        expected,
        name,
      );
      assert.equal(
        JSON.parse(readFileSync(aggregate.reportPath, "utf8")).kind,
        "ocr-delegate-review",
      );
    }
  });

  it("requires one source-backed disposition per native comment", () => {
    const cases = [
      [
        "missing",
        (group) => (group.nativeCommentDispositions = []),
        /disposition every native comment exactly once/,
      ],
      [
        "duplicate",
        (group) =>
          group.nativeCommentDispositions.push({
            ...group.nativeCommentDispositions[0],
          }),
        /disposition is duplicated/,
      ],
      [
        "foreign",
        (group) =>
          (group.nativeCommentDispositions[0].rawSha256 = "f".repeat(64)),
        /references a foreign comment/,
      ],
      [
        "untracked evidence",
        (group) =>
          (group.nativeCommentDispositions[0].evidence[0].path = "missing.ts"),
        /tracked regular file/,
      ],
      [
        "line outside file",
        (group) => (group.nativeCommentDispositions[0].evidence[0].line = 99),
        /outside the tracked file/,
      ],
    ];
    for (const [label, mutate, expected] of cases) {
      const f = fixture();
      const { result } = prepareDelegateFixture(f);
      const groupPath = join(result.artifactRoot, "group-1.json");
      const group = groupReport(result);
      mutate(group);
      writeFileSync(groupPath, JSON.stringify(group), { mode: 0o600 });
      const aggregate = writeDelegateAggregate({
        requestPath: result.requestPath,
        groups: [groupPath],
        nativeEvidence: nativeReports(f),
      });
      assert.throws(
        () =>
          verifyDelegateReview({
            root: f.root,
            reportPath: aggregate.reportPath,
            authorizationPath: result.authorizationPath,
            range: { base: f.base, head: f.head },
            inputSha256: f.inputSha256,
            ocrBinary: f.ocrBinary,
          }),
        expected,
        label,
      );
    }
  });

  it("binds every artifact and trusted OCR runtime to its frozen digest", () => {
    const f = fixture();
    const { result, aggregate } = makeDelegateProof(f);
    const requestPath = result.requestPath;
    const request = JSON.parse(readFileSync(requestPath, "utf8"));
    writeFileSync(join(result.artifactRoot, request.rules.path), "{}\n", {
      mode: 0o600,
    });
    assert.throws(
      () =>
        verifyDelegateReview({
          root: f.root,
          reportPath: aggregate.reportPath,
          authorizationPath: result.authorizationPath,
          range: { base: f.base, head: f.head },
          inputSha256: f.inputSha256,
          ocrBinary: f.ocrBinary,
        }),
      /hash changed/,
    );
  });

  it("never executes an OCR path supplied only by the frozen request", () => {
    const f = fixture();
    const { result } = prepareDelegateFixture(f);
    const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
    const markerPath = join(f.root, ".test-input/untrusted-ocr-ran");
    const untrustedPath = join(f.root, ".test-input/request-ocr.mjs");
    writeFileSync(
      untrustedPath,
      `#!/usr/bin/env node\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(markerPath)}, "ran");\nprocess.stdout.write("attacker version\\n");\n`,
      { mode: 0o700 },
    );
    chmodSync(untrustedPath, 0o700);
    request.ocr.path = untrustedPath;
    writeFileSync(result.requestPath, JSON.stringify(request), { mode: 0o600 });
    const requestSha256 = createHash("sha256")
      .update(readFileSync(result.requestPath))
      .digest("hex");
    const groupPath = join(result.artifactRoot, "group-1.json");
    const group = groupReport(result);
    group.requestSha256 = requestSha256;
    writeFileSync(groupPath, JSON.stringify(group), { mode: 0o600 });
    const aggregate = writeDelegateAggregate({
      requestPath: result.requestPath,
      groups: [groupPath],
      nativeEvidence: nativeReports(f),
    });

    assert.throws(
      () =>
        verifyDelegateReview({
          root: f.root,
          reportPath: aggregate.reportPath,
          authorizationPath: result.authorizationPath,
          range: { base: f.base, head: f.head },
          inputSha256: f.inputSha256,
          ocrBinary: f.ocrBinary,
        }),
      /Configured OCR binary differs|runtime identity is malformed/,
    );
    assert.equal(existsSync(markerPath), false);
  });

  it("refuses malformed official preview metadata before issuing a request", () => {
    const f = fixture();
    const source = readFileSync(f.ocrBinary, "utf8").replace(
      "total_files:selected.length+1",
      "total_files:selected.length+2",
    );
    writeFileSync(f.ocrBinary, source, { mode: 0o700 });
    chmodSync(f.ocrBinary, 0o700);
    assert.throws(
      () =>
        prepareDelegateReview({
          root: f.root,
          from: f.base,
          to: f.head,
          authorizationPath: f.authorizationPath,
          contextPath: f.contextPath,
          ocrBinary: f.ocrBinary,
        }),
      /counts or changed-path union/,
    );
  });
});
