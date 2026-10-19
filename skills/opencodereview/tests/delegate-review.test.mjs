import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import {
  prepareDelegateReview,
  verifyDelegateReview,
  writeDelegateAggregate,
} from "../scripts/delegate-review.mjs";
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

describe("provider-free explicit OCR delegate proof", () => {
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
      (value) => (value.failed = undefined),
      (value) => (value.waived = 1),
      (value) => (value.toolFailures = "0"),
      (value) => value.findings.push({ severity: "low" }),
      (value) => (value.excludedPathsReviewed = []),
      (value) => value.selectedPaths.push("README.md"),
    ];
    for (const mutate of mutations) {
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
      assert.throws(() =>
        verifyDelegateReview({
          root: f.root,
          reportPath: aggregate.reportPath,
          authorizationPath: result.authorizationPath,
          range: { base: f.base, head: f.head },
          inputSha256: f.inputSha256,
          ocrBinary: f.ocrBinary,
        }),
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
