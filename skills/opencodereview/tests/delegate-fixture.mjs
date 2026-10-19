import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  prepareDelegateReview,
  writeDelegateAggregate,
} from "../scripts/delegate-review.mjs";
import { fingerprint } from "../scripts/review-lib.mjs";

export function cleanupDelegateFixture(fixture) {
  rmSync(fixture.root, { recursive: true, force: true });
}

export function makeDelegateFixture(
  metadataDirectory = ".ocr-review",
  changedSource = "src/app.mjs",
) {
  const changedSources = Array.isArray(changedSource)
    ? changedSource
    : [changedSource];
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "lantern-delegate-review-")),
  );
  mkdirSync(join(root, metadataDirectory), { recursive: true });
  mkdirSync(join(root, ".test-input"), { recursive: true });
  mkdirSync(join(root, "packages/sample/test"), { recursive: true });
  mkdirSync(join(root, "apps"));
  for (const path of changedSources)
    mkdirSync(join(root, dirname(path)), { recursive: true });
  writeFileSync(
    join(root, ".gitignore"),
    ".lantern-dev/\n.ocr-review/\n.test-input/\n",
  );
  writeFileSync(
    join(root, "packages/sample/test/scoped.integration.test.ts"),
    'import { databaseUrlForTests } from "../../../test-support/database-url.js"; databaseUrlForTests();',
  );
  for (const [index, path] of changedSources.entries())
    writeFileSync(join(root, path), `export const value = ${index + 1};\n`);
  writeFileSync(join(root, "README.md"), "Before.\n");
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  for (const [index, path] of changedSources.entries())
    writeFileSync(join(root, path), `export const value = ${index + 2};\n`);
  writeFileSync(join(root, "README.md"), "After.\n");
  git("add", ".");
  git("commit", "-qm", "change");
  const head = git("rev-parse", "HEAD");
  const inputSha256 = fingerprint(root);
  const authorizationPath = join(root, ".test-input/input-authorization.json");
  const userInstruction =
    "I authorize GPT-6-Luna to review this exact committed range.";
  const contextPath = join(root, ".test-input/review-instructions.md");
  writeFileSync(
    contextPath,
    "Review changed source and tests for correctness, security, and regressions.",
    { mode: 0o600 },
  );
  writeFileSync(
    authorizationPath,
    JSON.stringify({
      schemaVersion: 1,
      kind: "ocr-delegate-authorization",
      authority: "user",
      reviewerModel: "gpt-6-luna",
      root,
      range: { base, head },
      inputSha256,
      userInstruction,
      rationale: "The configured native reviewer is unavailable for this task.",
    }),
    { mode: 0o600 },
  );
  const ocrBinary = join(root, ".test-input/fake-ocr.mjs");
  writeFileSync(
    ocrBinary,
    `#!/usr/bin/env node
const args=process.argv.slice(2);
if(args[0]==="--version"){process.stdout.write("open-code-review v-test\\n");process.exit(0)}
const flag=(key)=>args[args.indexOf(key)+1];
const root=flag("--repo"),from=flag("--from"),to=flag("--to");
const selected=${JSON.stringify(changedSources)};
if(args[0]!=="delegate")process.exit(2);
if(args[1]==="preview")process.stdout.write(JSON.stringify({schema_version:"1",mode:"range",repository:root,from,to,merge_base:from,total_files:selected.length+1,reviewable_count:selected.length,excluded_count:1,total_insertions:selected.length+1,total_deletions:selected.length+1,reviewable_files:selected.map(path=>({path,status:"modified",insertions:1,deletions:1})),excluded_files:[{path:"README.md",status:"modified",insertions:1,deletions:1,exclude_reason:"unsupported_ext"}]},null,2)+"\\n");
else if(args[1]==="rule"){const files=args.slice(args.indexOf("--background-file")+2);if(files[0]!=="--")process.exit(9);process.stdout.write(JSON.stringify({schema_version:"1",groups:[{group_id:1,source:"system",pattern:"default",files:files.slice(1)}]},null,2)+"\\n")}
else process.exit(2);
`,
    { mode: 0o700 },
  );
  chmodSync(ocrBinary, 0o700);
  return {
    root,
    git,
    base,
    head,
    inputSha256,
    authorizationPath,
    contextPath,
    ocrBinary,
    changedSources,
  };
}

export function prepareDelegateFixture(f = makeDelegateFixture()) {
  const result = prepareDelegateReview({
    root: f.root,
    from: f.base,
    to: f.head,
    authorizationPath: f.authorizationPath,
    contextPath: f.contextPath,
    ocrBinary: f.ocrBinary,
  });
  return { f, result };
}

function rawNativeReport(f) {
  const item = {
    item_id: "native-app",
    path:
      f.changedSources
        ?.slice()
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0] ?? "src/app.mjs",
    fingerprint: "native-file-fingerprint",
  };
  return {
    status: "complete",
    session_id: "native-session",
    comments: [{ finding: "preserved" }],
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
  };
}

export function nativeReports(f) {
  const directory = join(f.root, ".test-input/native");
  mkdirSync(directory, { recursive: true });
  const rawPath = join(directory, "ocr.json");
  writeFileSync(rawPath, JSON.stringify(rawNativeReport(f)), { mode: 0o600 });
  const wrapperPath = join(directory, "report.json");
  writeFileSync(
    wrapperPath,
    JSON.stringify({
      kind: "ocr-review",
      range: { base: f.base, head: f.head },
      result: {
        status: "findings",
        sessionId: "native-session",
        selected: 1,
        findings: 1,
      },
    }),
    { mode: 0o600 },
  );
  return [
    { role: "wrapper", path: wrapperPath },
    { role: "raw", path: rawPath },
  ];
}

export function groupReport(result) {
  const request = JSON.parse(readFileSync(result.requestPath, "utf8"));
  const rawSha256 = createHash("sha256")
    .update(
      JSON.stringify(
        rawNativeReport({
          root: request.root,
          base: request.range.base,
          head: request.range.head,
          changedSources: request.selected.map((item) => item.path),
        }),
      ),
    )
    .digest("hex");
  const files = [...request.selected, ...request.excluded].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const fileHashes = files.map(({ path, contentSha256, diffSha256 }) => ({
    path,
    contentSha256,
    diffSha256,
  }));
  return {
    schemaVersion: 1,
    kind: "ocr-delegate-group-review",
    requestSha256: result.requestSha256,
    reviewerModel: "gpt-6-luna",
    agentId: "explicit-luna-worker-1",
    status: "clean",
    selectedPaths: request.selected.map((item) => item.path),
    excludedPathsReviewed: ["README.md"],
    inputSha256Before: result.inputSha256,
    inputSha256After: result.inputSha256,
    fileSha256Before: fileHashes,
    fileSha256After: fileHashes,
    nativeCommentDispositions: [
      {
        rawSha256,
        commentIndex: 0,
        verdict: "not_actionable",
        reason:
          "The native comment is informational and requests no code change.",
        evidence: [{ path: request.selected[0].path, line: 1 }],
      },
    ],
    findings: [],
    failed: 0,
    waived: 0,
    toolFailures: 0,
  };
}

export function makeDelegateProof(f) {
  const { result } = prepareDelegateFixture(f);
  const groupPath = join(result.artifactRoot, "group-1.json");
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
