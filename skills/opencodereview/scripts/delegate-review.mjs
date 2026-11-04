import {
  accessSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { Buffer } from "node:buffer";
import { constants as fsConstants } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { classifyReview, createReviewContext } from "./review-slice.mjs";
import { artifactBase, fingerprint, git, resolveRange } from "./review-lib.mjs";

const AUTH_KIND = "ocr-delegate-authorization";
const REQUEST_KIND = "ocr-delegate-request";
const GROUP_KIND = "ocr-delegate-group-review";
const REVIEW_KIND = "ocr-delegate-review";
const REVIEWER_MODEL = "gpt-6-luna";
const REVIEW_MODES = new Set(["recovery", "primary"]);
const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
const MAX_AUTH_BYTES = 64 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const comparePaths = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const fail = (message) => {
  throw new Error(message);
};
const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const nonempty = (value) =>
  typeof value === "string" && value.trim().length > 0;

function safeRelativePath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !/[\0\r\n]/.test(value) &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    value.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

function canonicalRoot(root) {
  if (!isAbsolute(root)) fail("Repository root must be absolute");
  const canonical = realpathSync(root);
  if (canonical !== root) fail("Repository root must be its absolute realpath");
  if (git(canonical, ["rev-parse", "--show-toplevel"]) !== canonical)
    fail("Repository root is not the Git checkout root");
  return canonical;
}

function privateRegularFile(path, { maxBytes = MAX_ARTIFACT_BYTES } = {}) {
  if (typeof path !== "string" || !isAbsolute(path))
    fail("Artifact path must be absolute");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink())
    fail("Artifact must be a regular non-symlink file");
  if ((stat.mode & 0o077) !== 0)
    fail("Artifact permissions must be owner-only");
  if (stat.size > maxBytes) fail("Artifact exceeds the bounded size limit");
  const real = realpathSync(path);
  if (real !== path) fail("Artifact path must be its absolute realpath");
  return { bytes: readFileSync(real), path: real };
}

function privateDirectory(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    fail("Artifact root must be a regular non-symlink directory");
  if ((stat.mode & 0o077) !== 0)
    fail("Artifact root permissions must be owner-only");
  const real = realpathSync(path);
  if (real !== path) fail("Artifact root must be its absolute realpath");
  return real;
}

function jsonBytes(bytes, label, maxBytes = MAX_ARTIFACT_BYTES) {
  if (bytes.length > maxBytes) fail(`${label} exceeds the bounded size limit`);
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    if (!isRecord(value)) fail(`${label} must be a JSON object`);
    return value;
  } catch (error) {
    if (error instanceof SyntaxError) fail(`${label} is not valid JSON`);
    throw error;
  }
}

function readJsonFile(path, label, maxBytes = MAX_ARTIFACT_BYTES) {
  const file = privateRegularFile(path, { maxBytes });
  return { ...file, value: jsonBytes(file.bytes, label, maxBytes) };
}

function assertInside(root, path) {
  const target = realpathSync(path);
  const rel = relative(root, target);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    fail("Evidence must remain inside its private artifact root");
  return target;
}

function validateAuthorization(value, root, range, inputSha256) {
  const reviewMode =
    value.reviewMode === undefined ? "recovery" : value.reviewMode;
  if (!REVIEW_MODES.has(reviewMode))
    fail("Separate authorization reviewMode must be primary or recovery");
  const reviewLimits = value.reviewLimits;
  if (reviewLimits !== undefined) {
    const limits = {
      maxMinutes: 20,
      maxRequests: 50,
      maxContextChars: 200000,
    };
    if (
      !isRecord(reviewLimits) ||
      Object.keys(reviewLimits).length === 0 ||
      Object.keys(reviewLimits).some((key) => !Object.hasOwn(limits, key)) ||
      Object.entries(reviewLimits).some(
        ([key, value]) =>
          !Number.isSafeInteger(value) || value <= 0 || value > limits[key],
      )
    )
      fail(
        "Separate authorization reviewLimits are malformed or out of bounds",
      );
  }
  if (
    value.schemaVersion !== 1 ||
    value.kind !== AUTH_KIND ||
    value.authority !== "user" ||
    value.reviewerModel !== REVIEWER_MODEL ||
    value.root !== root ||
    value.range?.base !== range.base ||
    value.range?.head !== range.head ||
    value.inputSha256 !== inputSha256 ||
    !nonempty(value.userInstruction) ||
    !nonempty(value.rationale)
  )
    fail(
      "Separate user authorization does not match the reviewer, root, range, or source",
    );
  return { reviewMode, reviewLimits };
}

function verifiedReviewMode(value, label) {
  const mode = value.reviewMode === undefined ? "recovery" : value.reviewMode;
  if (!REVIEW_MODES.has(mode))
    fail(`${label} reviewMode must be primary or recovery`);
  return mode;
}

function exactRange(root, range) {
  if (
    !isRecord(range) ||
    !/^[a-f0-9]{40,64}$/.test(range.base ?? "") ||
    !/^[a-f0-9]{40,64}$/.test(range.head ?? "")
  )
    fail("Review range must contain full base and head commit identifiers");
  const resolved = resolveRange(root, range.base, range.head);
  if (
    resolved.base !== range.base ||
    resolved.head !== range.head ||
    git(root, ["rev-parse", "HEAD"]) !== range.head
  )
    fail("Checkout does not match the requested committed range");
  if (git(root, ["status", "--porcelain"]))
    fail(
      "Delegate preparation and verification require a clean committed checkout",
    );
  return resolved;
}

function trustedOcr(ocrBinary) {
  let requested = ocrBinary;
  if (requested !== undefined) {
    if (!isAbsolute(requested))
      fail("Trusted OCR binary option must be an absolute path");
  } else {
    requested = execFileSync("which", ["ocr"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  }
  const path = realpathSync(requested);
  const stat = statSync(path);
  if (!stat.isFile()) fail("Configured OCR executable is not a regular file");
  accessSync(path, fsConstants.X_OK);
  const bytes = readFileSync(path);
  const version = execFileSync(path, ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
  }).trim();
  if (!version || version.length > 1024)
    fail("OCR binary has no valid version identity");
  return { path, sha256: sha256(bytes), version };
}

function assertSameOcr(before, frozen) {
  if (
    !isRecord(frozen) ||
    frozen.path !== before.path ||
    frozen.sha256 !== before.sha256 ||
    frozen.version !== before.version
  )
    fail(
      "Configured OCR binary differs from the frozen provider-free preparation identity",
    );
}

function runDelegate(ocr, root, range, contextPath, paths, command) {
  const common = [
    "delegate",
    command,
    "--repo",
    root,
    "--from",
    range.base,
    "--to",
    range.head,
    "--format",
    "json",
    "--background-file",
    contextPath,
  ];
  if (command === "rule") common.push("--", ...paths);
  return execFileSync(ocr.path, common, {
    cwd: root,
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
    maxBuffer: MAX_ARTIFACT_BYTES,
  });
}

function previewPaths(value, root, range) {
  if (
    value.schema_version !== "1" ||
    value.mode !== "range" ||
    value.repository !== root ||
    value.from !== range.base ||
    value.to !== range.head ||
    value.merge_base !== range.base ||
    !Number.isSafeInteger(value.total_files) ||
    !Number.isSafeInteger(value.reviewable_count) ||
    !Number.isSafeInteger(value.excluded_count) ||
    value.total_files < 0 ||
    value.reviewable_count < 0 ||
    value.excluded_count < 0 ||
    !Number.isSafeInteger(value.total_insertions) ||
    !Number.isSafeInteger(value.total_deletions) ||
    value.total_insertions < 0 ||
    value.total_deletions < 0 ||
    !Array.isArray(value.reviewable_files) ||
    !Array.isArray(value.excluded_files)
  )
    fail(
      "Official delegate preview has missing or inconsistent range metadata",
    );
  const selected = value.reviewable_files.map((x) => x?.path);
  const excluded = value.excluded_files.map((x) => x?.path);
  const all = [...selected, ...excluded];
  const entries = [...value.reviewable_files, ...value.excluded_files];
  if (
    value.total_files !== all.length ||
    value.reviewable_count !== selected.length ||
    value.excluded_count !== excluded.length ||
    entries.some(
      (item) =>
        !isRecord(item) ||
        !nonempty(item.status) ||
        !Number.isSafeInteger(item.insertions) ||
        !Number.isSafeInteger(item.deletions) ||
        item.insertions < 0 ||
        item.deletions < 0,
    ) ||
    entries.reduce((sum, item) => sum + item.insertions, 0) !==
      value.total_insertions ||
    entries.reduce((sum, item) => sum + item.deletions, 0) !==
      value.total_deletions ||
    !all.every(safeRelativePath) ||
    new Set(all).size !== all.length
  )
    fail("Official delegate preview counts or changed-path union are invalid");
  if (!selected.length)
    fail("Official delegate preview has no selected source files");
  return {
    selected: [...selected].sort(comparePaths),
    excluded: [...excluded].sort(comparePaths),
    all: [...all].sort(comparePaths),
  };
}

function validateRules(value, allPaths) {
  if (value.schema_version !== "1" || !Array.isArray(value.groups))
    fail("Official delegate rules output is malformed");
  const paths = value.groups.flatMap((group) =>
    Array.isArray(group?.files) ? group.files : [],
  );
  if (
    paths.some((path) => !safeRelativePath(path)) ||
    new Set(paths).size !== paths.length ||
    paths.length !== allPaths.length ||
    [...paths].sort(comparePaths).some((path, i) => path !== allPaths[i])
  )
    fail("Official delegate rules do not cover the exact changed-path union");
}

function sourceFileEvidence(root, range, paths) {
  const changed = git(root, [
    "diff",
    "--no-ext-diff",
    "--name-only",
    "-z",
    range.base,
    range.head,
  ])
    .split("\0")
    .filter(Boolean);
  if (
    new Set(changed).size !== changed.length ||
    changed.some((path) => !safeRelativePath(path)) ||
    changed.sort(comparePaths).join("\0") !== paths.join("\0")
  )
    fail("Official delegate preview does not match Git changed paths exactly");
  return paths.map((path) => {
    const absolute = join(root, path);
    const headEntry = git(root, ["ls-tree", range.head, "--", path]);
    const gitlink = /^160000 commit ([a-f0-9]{40,64})\t/.exec(headEntry);
    let stat;
    try {
      stat = lstatSync(absolute);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const headEntry = git(root, ["ls-tree", range.head, "--", path]);
      const baseEntry = git(root, ["ls-tree", range.base, "--", path]);
      if (headEntry || !/^100(?:644|755) blob /.test(baseEntry))
        fail(`Changed path is missing from the checked-out source: ${path}`);
    }
    if (gitlink) {
      if (
        !stat?.isDirectory() ||
        stat.isSymbolicLink() ||
        realpathSync(absolute) !== absolute ||
        git(absolute, ["rev-parse", "--show-toplevel"]) !== absolute ||
        git(absolute, ["rev-parse", "HEAD"]) !== gitlink[1] ||
        git(absolute, ["status", "--porcelain", "--untracked-files=normal"])
      )
        fail(
          `Changed submodule must be clean and checked out at its exact Gitlink: ${path}`,
        );
    } else if (stat && (!stat.isFile() || stat.isSymbolicLink()))
      fail(`Changed path is not a regular checked-out file: ${path}`);
    const content = gitlink
      ? Buffer.from(`${headEntry}\n`)
      : execFileSync(
          "git",
          ["show", `${stat ? range.head : range.base}:${path}`],
          {
            cwd: root,
            encoding: "buffer",
            stdio: ["ignore", "pipe", "pipe"],
            maxBuffer: MAX_ARTIFACT_BYTES,
          },
        );
    if (content.length > MAX_ARTIFACT_BYTES)
      fail(`Changed source exceeds the per-file bound: ${path}`);
    const diff = execFileSync(
      "git",
      ["diff", "--no-ext-diff", "--binary", range.base, range.head, "--", path],
      { cwd: root, encoding: "buffer", stdio: ["ignore", "pipe", "pipe"] },
    );
    return {
      path,
      contentSha256: sha256(content),
      diffSha256: sha256(diff),
    };
  });
}

function makeDirectory(root, artifactRoot) {
  const metadataPath = artifactBase(root);
  const path = artifactRoot
    ? resolve(artifactRoot)
    : join(metadataPath, `delegate-review-${randomUUID()}`);
  const rel = relative(metadataPath, path);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    fail(
      "Delegate artifact root must be inside the configured review artifact directory",
    );
  git(root, ["check-ignore", "--quiet", "--", relative(root, path)]);
  mkdirSync(metadataPath, { recursive: true, mode: 0o700 });
  const metadataStat = lstatSync(metadataPath);
  if (!metadataStat.isDirectory() || metadataStat.isSymbolicLink())
    fail("Review artifact base must be a regular non-symlink directory");
  const metadataRoot = realpathSync(metadataPath);
  if (!assertInside(root, metadataRoot))
    fail("Invalid repository metadata root");
  if (metadataRoot !== metadataPath)
    fail(
      "Delegate artifact root must be inside the configured review artifact directory",
    );
  mkdirSync(path, { mode: 0o700 });
  chmodSync(path, 0o700);
  return privateDirectory(path);
}

function writePrivate(path, bytes, { maxBytes = MAX_ARTIFACT_BYTES } = {}) {
  if (bytes.length > maxBytes) fail("Artifact exceeds the bounded size limit");
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  chmodSync(path, 0o600);
  return { path, sha256: sha256(bytes) };
}

function writeDeterministicPrivate(path, bytes) {
  try {
    const existing = privateRegularFile(path);
    if (!existing.bytes.equals(bytes))
      fail(
        "A deterministic Codex artifact already exists with different bytes",
      );
    return { path: existing.path, sha256: sha256(existing.bytes) };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return writePrivate(path, bytes);
}

function codexRequest(requestPath, expectedRequestSha256, ocrBinary) {
  const requestFile = privateRegularFile(requestPath);
  const request = jsonBytes(requestFile.bytes, "Delegate request");
  const requestSha256 = sha256(requestFile.bytes);
  if (
    request.schemaVersion !== 1 ||
    request.kind !== REQUEST_KIND ||
    request.reviewerModel !== REVIEWER_MODEL ||
    (expectedRequestSha256 !== undefined &&
      requestSha256 !== expectedRequestSha256)
  )
    fail("Codex attestation preparation does not match the frozen request");
  const root = canonicalRoot(request.root);
  const range = exactRange(root, request.range);
  if (
    request.sourceHead !== range.head ||
    request.inputSha256 !== fingerprint(root)
  )
    fail("Frozen delegate request is stale for the current source and head");
  const files = [...request.selected, ...request.excluded].sort((a, b) =>
    comparePaths(a.path, b.path),
  );
  const artifactRoot = privateDirectory(dirname(requestFile.path));
  assertInside(artifactBase(root), artifactRoot);
  const authorizationRef = artifactReference(
    root,
    artifactRoot,
    request.authorization,
    "Delegate authorization",
  );
  const previewRef = artifactReference(
    root,
    artifactRoot,
    request.preview,
    "Delegate preview",
  );
  const rulesRef = artifactReference(
    root,
    artifactRoot,
    request.rules,
    "Delegate rules",
  );
  const authorization = validateAuthorization(
    jsonBytes(authorizationRef.bytes, "Delegate authorization", MAX_AUTH_BYTES),
    root,
    range,
    request.inputSha256,
  );
  if (
    authorization.reviewMode !==
      verifiedReviewMode(request, "Delegate request") ||
    JSON.stringify(authorization.reviewLimits) !==
      JSON.stringify(request.reviewLimits)
  )
    fail(
      "Frozen delegate request differs from its separately supplied authorization",
    );
  verifyOfficialPreparation(
    root,
    artifactRoot,
    { value: request, preview: previewRef, rules: rulesRef },
    range,
    ocrBinary,
  );
  assertSameFiles(
    currentFileEvidence(root, range, files),
    files,
    "Current Git source",
  );
  return {
    bytes: requestFile.bytes,
    path: requestFile.path,
    root,
    range,
    request,
    requestSha256,
    artifactRoot,
  };
}

function codexAttestationSchema(frozen) {
  const request = frozen.request;
  const selected = request.selected.map((item) => item.path).sort(comparePaths);
  const excluded = request.excluded.map((item) => item.path).sort(comparePaths);
  const pathItems = (paths) => ({
    type: "string",
    ...(paths.length > 0 ? { enum: paths } : {}),
  });
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    required: [
      "schemaVersion",
      "kind",
      "requestSha256",
      "status",
      "selectedPaths",
      "excludedPathsReviewed",
      "sourceUnchanged",
      "nativeCommentDispositions",
      "findings",
      "failed",
      "waived",
      "toolFailures",
    ],
    properties: {
      schemaVersion: { type: "integer", const: 1 },
      kind: { type: "string", const: GROUP_KIND },
      requestSha256: {
        type: "string",
        const: frozen.requestSha256,
      },
      status: {
        type: "string",
        enum: ["clean", "findings", "incomplete"],
      },
      selectedPaths: {
        type: "array",
        minItems: 0,
        maxItems: selected.length,
        items: pathItems(selected),
      },
      excludedPathsReviewed: {
        type: "array",
        minItems: 0,
        maxItems: excluded.length,
        items: pathItems(excluded),
      },
      sourceUnchanged: { type: "boolean" },
      nativeCommentDispositions: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "rawSha256",
            "commentIndex",
            "verdict",
            "reason",
            "evidence",
          ],
          properties: {
            rawSha256: {
              type: "string",
              pattern: "^[a-f0-9]{64}$",
            },
            commentIndex: { type: "integer", minimum: 0 },
            verdict: {
              type: "string",
              enum: ["not_actionable", "resolved"],
            },
            reason: { type: "string", minLength: 1, maxLength: 2048 },
            evidence: {
              type: "array",
              minItems: 1,
              maxItems: 5,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["path", "line"],
                properties: {
                  path: { type: "string", minLength: 1 },
                  line: { type: "integer", minimum: 1 },
                },
              },
            },
          },
        },
      },
      findings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["path", "line", "severity", "message"],
          properties: {
            path: { type: "string", minLength: 1 },
            line: { type: "integer", minimum: 1 },
            severity: {
              type: "string",
              enum: ["low", "medium", "high", "critical"],
            },
            message: { type: "string", minLength: 1 },
          },
        },
      },
      failed: { type: "integer", minimum: 0 },
      waived: { type: "integer", minimum: 0 },
      toolFailures: { type: "integer", minimum: 0 },
    },
  };
  const prompt = [
    "Review only the frozen request and return one JSON object matching the supplied schema.",
    "Report your actual independent judgment. Do not claim a path was reviewed unless you inspected it.",
    "Include every selected path and every excluded path you inspected exactly once; report gaps, findings, failures, and native comment dispositions honestly.",
    "Set sourceUnchanged to true only if the reviewed source remained unchanged; otherwise report false and use status incomplete.",
    "Do not create or transcribe source hashes. The host measures before/after hashes from the frozen request and current checkout.",
    `Frozen request SHA-256: ${frozen.requestSha256}`,
    `Frozen request file: ${frozen.path}`,
    `Official preview file: ${resolve(frozen.artifactRoot, request.preview.path)}`,
    `Official rules file: ${resolve(frozen.artifactRoot, request.rules.path)}`,
    `Review context file: ${resolve(frozen.artifactRoot, request.context.path)}`,
    `Selected paths: ${JSON.stringify(selected)}`,
    `Excluded paths: ${JSON.stringify(excluded)}`,
  ].join("\n");
  return {
    schema,
    prompt,
    requestSha256: frozen.requestSha256,
    attestationPath: `codex-attestation-${frozen.requestSha256}.json`,
    groupPath: `codex-group-${frozen.requestSha256}.json`,
    nativeEvidencePaths: [
      `native-wrapper-${frozen.requestSha256}.json`,
      `native-raw-${frozen.requestSha256}.json`,
    ],
  };
}

/** Prepare strict current-request-bound Codex response materials. */
export function prepareCodexAttestation({ requestPath, ocrBinary }) {
  const initial = codexRequest(requestPath, undefined, ocrBinary);
  return codexAttestationSchema(initial);
}

/** Preserve an actual Codex response and assemble objective hashes for the existing verifier. */
export function assembleCodexAttestation({
  requestPath,
  requestSha256,
  attestationBytes,
  reviewerIdentity,
  authorizationPath,
  nativeEvidence = [],
  ocrBinary,
}) {
  const frozen = codexRequest(requestPath, requestSha256, ocrBinary);
  if (
    !isRecord(reviewerIdentity) ||
    reviewerIdentity.model !== frozen.request.reviewerModel ||
    !nonempty(reviewerIdentity.threadId) ||
    !nonempty(reviewerIdentity.agentId)
  )
    fail(
      "Host-selected Codex reviewer model, thread, and agent identity are required",
    );
  const rawBytes = Buffer.isBuffer(attestationBytes)
    ? attestationBytes
    : typeof attestationBytes === "string"
      ? Buffer.from(attestationBytes)
      : null;
  if (!rawBytes) fail("Actual Codex attestation bytes are required");
  const value = jsonBytes(rawBytes, "Codex attestation");
  const expected = codexAttestationSchema(frozen).schema;
  const allowed = new Set(expected.required);
  if (
    Object.keys(value).some((key) => !allowed.has(key)) ||
    expected.required.some((key) => !Object.hasOwn(value, key)) ||
    value.schemaVersion !== 1 ||
    value.kind !== GROUP_KIND ||
    value.requestSha256 !== frozen.requestSha256 ||
    value.status !== "clean"
  )
    fail(
      "Codex attestation is malformed, stale, or mismatches the host-selected reviewer",
    );
  const selected = frozen.request.selected
    .map((item) => item.path)
    .sort(comparePaths);
  const excluded = frozen.request.excluded
    .map((item) => item.path)
    .sort(comparePaths);
  const exactPaths = (actual, wanted) =>
    Array.isArray(actual) &&
    actual.length === wanted.length &&
    new Set(actual).size === actual.length &&
    [...actual]
      .sort(comparePaths)
      .every((path, index) => path === wanted[index]);
  if (
    !exactPaths(value.selectedPaths, selected) ||
    !exactPaths(value.excludedPathsReviewed, excluded) ||
    value.sourceUnchanged !== true ||
    !Array.isArray(value.nativeCommentDispositions) ||
    !Array.isArray(value.findings) ||
    value.findings.length !== 0 ||
    !Number.isSafeInteger(value.failed) ||
    !Number.isSafeInteger(value.waived) ||
    !Number.isSafeInteger(value.toolFailures) ||
    value.failed !== 0 ||
    value.waived !== 0 ||
    value.toolFailures !== 0
  )
    fail(
      "Codex attestation does not provide exact frozen coverage and complete judgments",
    );
  const frozenFiles = [
    ...frozen.request.selected,
    ...frozen.request.excluded,
  ].sort((a, b) => comparePaths(a.path, b.path));
  const current = currentFileEvidence(frozen.root, frozen.range, frozenFiles);
  assertSameFiles(current, frozenFiles, "Current Git source");
  const inputSha256After = fingerprint(frozen.root);
  if (
    inputSha256After !== frozen.request.inputSha256 ||
    git(frozen.root, ["rev-parse", "HEAD"]) !== frozen.range.head
  )
    fail("Source changed during Codex attestation assembly");
  const fileHashesBefore = frozenFiles.map(
    ({ path, contentSha256, diffSha256 }) => ({
      path,
      contentSha256,
      diffSha256,
    }),
  );
  const fileHashesAfter = current.map(
    ({ path, contentSha256, diffSha256 }) => ({
      path,
      contentSha256,
      diffSha256,
    }),
  );
  const rawRefPath = join(
    frozen.artifactRoot,
    `codex-attestation-${frozen.requestSha256}.json`,
  );
  const rawRef = writeDeterministicPrivate(rawRefPath, rawBytes);
  const group = {
    ...value,
    inputSha256Before: frozen.request.inputSha256,
    inputSha256After,
    reviewerModel: reviewerIdentity.model,
    agentId: reviewerIdentity.agentId,
    threadId: reviewerIdentity.threadId,
    fileSha256Before: fileHashesBefore,
    fileSha256After: fileHashesAfter,
    reviewerAttestation: {
      path: relative(frozen.artifactRoot, rawRef.path),
      sha256: rawRef.sha256,
    },
  };
  const groupPath = join(
    frozen.artifactRoot,
    `codex-group-${frozen.requestSha256}.json`,
  );
  const groupBytes = Buffer.from(`${JSON.stringify(group, null, 2)}\n`);
  const groupRef = writeDeterministicPrivate(groupPath, groupBytes);
  if (!authorizationPath)
    fail("Separate authorizationPath is required for Codex proof verification");
  const aggregate = writeDelegateAggregate({
    requestPath: frozen.path,
    groups: [groupRef.path],
    nativeEvidence,
  });
  const proof = verifyDelegateReview({
    root: frozen.root,
    reportPath: aggregate.reportPath,
    authorizationPath,
    range: frozen.range,
    inputSha256: frozen.request.inputSha256,
    ocrBinary,
  });
  return {
    ...groupRef,
    groupPath: groupRef.path,
    attestationPath: rawRef.path,
    attestationSha256: rawRef.sha256,
    reviewerIdentity: {
      model: reviewerIdentity.model,
      threadId: reviewerIdentity.threadId,
      agentId: reviewerIdentity.agentId,
    },
    aggregate,
    proof,
  };
}

function artifactReference(root, artifactRoot, ref, label) {
  if (
    !isRecord(ref) ||
    !safeRelativePath(ref.path) ||
    !HASH.test(ref.sha256 ?? "")
  )
    fail(`${label} reference is malformed`);
  const path = resolve(artifactRoot, ref.path);
  const file = privateRegularFile(path);
  const target = assertInside(artifactRoot, path);
  if (sha256(file.bytes) !== ref.sha256) fail(`${label} artifact hash changed`);
  return { ...file, relativePath: relative(artifactRoot, target) };
}

function exactFileMap(value, expected, label) {
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  const seen = new Set();
  for (const item of value) {
    if (
      !isRecord(item) ||
      !safeRelativePath(item.path) ||
      !HASH.test(item.contentSha256 ?? "") ||
      !HASH.test(item.diffSha256 ?? "") ||
      seen.has(item.path)
    )
      fail(`${label} contains malformed or duplicate file evidence`);
    seen.add(item.path);
  }
  if (
    seen.size !== expected.length ||
    expected.some((path, i) => value[i]?.path !== path)
  )
    fail(`${label} does not match the official preview path list exactly`);
  return value;
}

function currentFileEvidence(root, range, expected) {
  return sourceFileEvidence(
    root,
    range,
    expected.map((item) => item.path),
  );
}

function assertSameFiles(actual, expected, label) {
  if (
    actual.length !== expected.length ||
    actual.some(
      (item, i) =>
        item.path !== expected[i].path ||
        item.contentSha256 !== expected[i].contentSha256 ||
        item.diffSha256 !== expected[i].diffSha256,
    )
  )
    fail(`${label} changed after delegate preparation`);
}

function validateGroup(value, request) {
  const integer = (number) => Number.isSafeInteger(number) && number >= 0;
  if (
    value.schemaVersion !== 1 ||
    value.kind !== GROUP_KIND ||
    value.requestSha256 !== request.sha256 ||
    value.reviewerModel !== REVIEWER_MODEL ||
    !nonempty(value.agentId) ||
    value.status !== "clean" ||
    !Array.isArray(value.selectedPaths) ||
    !Array.isArray(value.excludedPathsReviewed) ||
    !Array.isArray(value.nativeCommentDispositions) ||
    !Array.isArray(value.findings) ||
    value.findings.length !== 0 ||
    !integer(value.failed) ||
    !integer(value.waived) ||
    !integer(value.toolFailures) ||
    value.failed !== 0 ||
    value.waived !== 0 ||
    value.toolFailures !== 0 ||
    value.inputSha256Before !== request.value.inputSha256 ||
    value.inputSha256After !== request.value.inputSha256
  )
    fail(
      "Delegate group is missing clean, exact-count proof or reports findings/failures",
    );
  const selected = [...request.value.selected]
    .map((x) => x.path)
    .sort(comparePaths);
  const excluded = [...request.value.excluded]
    .map((x) => x.path)
    .sort(comparePaths);
  const paths = [...value.selectedPaths, ...value.excludedPathsReviewed];
  if (
    !paths.every(safeRelativePath) ||
    new Set(paths).size !== paths.length ||
    value.selectedPaths.some((path) => !selected.includes(path)) ||
    value.excludedPathsReviewed.some((path) => !excluded.includes(path))
  )
    fail("Delegate group contains unexpected or overlapping paths");
  const files = exactFileMap(
    value.fileSha256Before,
    [...value.selectedPaths, ...value.excludedPathsReviewed].sort(comparePaths),
    "Delegate group before-file hashes",
  );
  const after = exactFileMap(
    value.fileSha256After,
    [...value.selectedPaths, ...value.excludedPathsReviewed].sort(comparePaths),
    "Delegate group after-file hashes",
  );
  if (
    files.some(
      (item, i) =>
        item.contentSha256 !== after[i].contentSha256 ||
        item.diffSha256 !== after[i].diffSha256,
    )
  )
    fail("Delegate group source changed during review");
  return value;
}

function nativeIdentity(value, raw, role, range, root) {
  if (!isRecord(value) || !["wrapper", "raw"].includes(role))
    fail("Native evidence identity is malformed");
  if (role === "raw") {
    if (!Array.isArray(raw?.comments))
      fail("Native raw evidence must retain its comments array");
    const classified = classifyReview(
      raw,
      raw?.manifest?.input
        ? {
            base: raw.manifest.input.resolved_base,
            head: raw.manifest.input.resolved_head,
          }
        : range,
    );
    if (
      !raw?.session_id ||
      value.kind !== "ocr-review-raw" ||
      value.sessionId !== raw.session_id ||
      value.status !== classified.status ||
      value.range?.base !== raw?.manifest?.input?.resolved_base ||
      value.range?.head !== raw?.manifest?.input?.resolved_head ||
      value.selected !== raw?.manifest?.coverage?.selected?.length ||
      value.findings !== raw?.comments?.length ||
      value.commentCount !== raw?.comments?.length ||
      JSON.stringify(value.paths) !==
        JSON.stringify(
          raw?.manifest?.coverage?.selected?.map(({ path, fingerprint }) => ({
            path,
            fingerprint,
          })),
        )
    )
      fail(
        "Native raw evidence identity does not match its preserved OCR report",
      );
  } else {
    const status = raw?.result?.status ?? raw?.status;
    const sessionId = raw?.result?.sessionId ?? raw?.sessionId;
    const selected = raw?.result?.selected ?? raw?.selected;
    const findings = raw?.result?.findings ?? raw?.findings;
    const paths = raw?.result?.paths ?? raw?.paths;
    if (
      (raw?.kind !== "ocr-review" && raw?.kind !== "ocr-review-groups") ||
      value.kind !== raw.kind ||
      value.status !== status ||
      value.sessionId !== sessionId ||
      value.selected !== selected ||
      value.findings !== findings ||
      JSON.stringify(value.paths) !== JSON.stringify(paths) ||
      JSON.stringify(value.range) !== JSON.stringify(raw.range)
    )
      fail("Native wrapper evidence is not a native OCR wrapper report");
    if (
      typeof status !== "string" ||
      typeof value.range?.base !== "string" ||
      typeof value.range?.head !== "string"
    )
      fail("Native wrapper evidence identity or current range is inconsistent");
  }
  const base = value.range?.base;
  const head = value.range?.head;
  if (
    typeof base !== "string" ||
    typeof head !== "string" ||
    git(root, ["merge-base", base, range.head]) !== base ||
    git(root, ["merge-base", head, range.head]) !== head
  )
    fail(
      "Native evidence range is not an ancestor subrange of the delegate range",
    );
  return value;
}

function nativeSummary(parsed, role) {
  if (role === "raw") {
    const range = {
      base: parsed?.manifest?.input?.resolved_base,
      head: parsed?.manifest?.input?.resolved_head,
    };
    const classified = classifyReview(parsed, range);
    return {
      kind: "ocr-review-raw",
      range,
      sessionId: parsed?.session_id,
      status: classified.status,
      selected: parsed?.manifest?.coverage?.selected?.length,
      findings: parsed?.comments?.length,
      commentCount: parsed?.comments?.length,
      paths: parsed?.manifest?.coverage?.selected?.map(
        ({ path, fingerprint }) => ({
          path,
          fingerprint,
        }),
      ),
    };
  }
  return {
    kind: parsed.kind,
    range: parsed.range,
    sessionId: parsed.result?.sessionId ?? parsed.sessionId,
    status: parsed.result?.status ?? parsed.status,
    selected: parsed.result?.selected ?? parsed.selected,
    findings: parsed.result?.findings ?? parsed.findings,
    paths: parsed.result?.paths ?? parsed.paths,
  };
}

function collectNativeEvidence(root, artifactRoot, values, range) {
  if (!Array.isArray(values))
    fail("Native evidence references must be an array");
  if (values.length === 0) return [];
  if (values.length < 2)
    fail("Native wrapper and raw OCR references are required as provenance");
  const roles = new Set();
  const result = [];
  for (const value of values) {
    if (!isRecord(value) || !["wrapper", "raw"].includes(value.role))
      fail("Native evidence reference role is invalid");
    const ref = artifactReference(root, artifactRoot, value, "Native evidence");
    const parsed = jsonBytes(ref.bytes, "Native evidence");
    const identity = nativeIdentity(
      value.identity,
      parsed,
      value.role,
      range,
      root,
    );
    if (roles.has(value.role)) fail("Duplicate native evidence role");
    roles.add(value.role);
    result.push({
      role: value.role,
      path: ref.relativePath,
      sha256: sha256(ref.bytes),
      identity: {
        kind: identity.kind,
        range: identity.range,
        sessionId: identity.sessionId,
        status: identity.status,
        selected: identity.selected,
        findings: identity.findings,
        ...(value.role === "raw"
          ? { commentCount: identity.commentCount }
          : {}),
        paths: identity.paths,
      },
    });
  }
  if (!roles.has("wrapper") || !roles.has("raw"))
    fail("Native evidence must preserve both wrapper and raw OCR reports");
  const wrapper = result.find((item) => item.role === "wrapper").identity;
  const raw = result.find((item) => item.role === "raw").identity;
  if (
    (wrapper.selected !== undefined &&
      raw.selected !== undefined &&
      wrapper.selected !== raw.selected) ||
    (wrapper.findings !== undefined &&
      raw.findings !== undefined &&
      wrapper.findings !== raw.findings)
  )
    fail("Native wrapper and raw OCR counts disagree");
  if (
    (wrapper.status === "clean" &&
      (raw.status !== "clean" || raw.commentCount !== 0)) ||
    (wrapper.status === "findings" &&
      (raw.status !== "findings" ||
        !Number.isSafeInteger(wrapper.findings) ||
        wrapper.findings !== raw.commentCount))
  )
    fail("Native wrapper status disagrees with classified raw OCR comments");
  if (
    wrapper.sessionId !== raw.sessionId ||
    wrapper.range.base !== raw.range.base ||
    wrapper.range.head !== raw.range.head
  )
    fail("Native wrapper and raw OCR evidence identify different review runs");
  return result;
}

function verifyNativeCommentDispositions(root, groups, nativeEvidence) {
  const raw = nativeEvidence.find((item) => item.role === "raw");
  if (!raw) {
    if (nativeEvidence.length !== 0)
      fail("Native evidence must preserve both wrapper and raw OCR reports");
    if (groups.some((group) => group.nativeCommentDispositions.length !== 0))
      fail(
        "Primary review without native evidence cannot declare native comments",
      );
    return;
  }
  if (!raw || !Number.isSafeInteger(raw.identity.commentCount))
    fail("Native raw evidence does not declare an exact comment count");
  const seen = new Set();
  for (const group of groups) {
    for (const item of group.nativeCommentDispositions) {
      if (
        !isRecord(item) ||
        item.rawSha256 !== raw.sha256 ||
        !Number.isSafeInteger(item.commentIndex) ||
        item.commentIndex < 0 ||
        item.commentIndex >= raw.identity.commentCount ||
        !["not_actionable", "resolved"].includes(item.verdict) ||
        !nonempty(item.reason) ||
        item.reason.length > 2048 ||
        !Array.isArray(item.evidence) ||
        item.evidence.length === 0 ||
        item.evidence.length > 5
      )
        fail(
          "Native comment disposition is malformed or references a foreign comment",
        );
      const key = `${item.rawSha256}:${item.commentIndex}`;
      if (seen.has(key)) fail("Native comment disposition is duplicated");
      seen.add(key);
      for (const evidence of item.evidence) {
        if (
          !isRecord(evidence) ||
          !safeRelativePath(evidence.path) ||
          !Number.isSafeInteger(evidence.line) ||
          evidence.line < 1
        )
          fail("Native comment disposition evidence path or line is malformed");
        const path = join(root, evidence.path);
        let stat;
        try {
          stat = lstatSync(path);
        } catch {
          fail(
            "Native comment disposition evidence must reference a tracked regular file",
          );
        }
        if (
          !stat.isFile() ||
          stat.isSymbolicLink() ||
          realpathSync(path) !== path ||
          git(root, ["ls-files", "--error-unmatch", "--", evidence.path]) !==
            evidence.path
        )
          fail(
            "Native comment disposition evidence must reference a tracked regular file",
          );
        const lineCount = readFileSync(path, "utf8").split(/\r?\n/).length;
        if (evidence.line > lineCount)
          fail(
            "Native comment disposition evidence line is outside the tracked file",
          );
      }
    }
  }
  if (seen.size !== raw.identity.commentCount)
    fail("Delegate groups must disposition every native comment exactly once");
}

function proofDigest(report, dependencies) {
  const unsigned = { ...report };
  delete unsigned.evidenceSha256;
  const canonical = JSON.stringify({
    report: unsigned,
    dependencies: dependencies
      .map(({ path, bytes }) => ({ path, sha256: sha256(bytes) }))
      .sort((a, b) => comparePaths(a.path, b.path)),
  });
  return sha256(Buffer.from(canonical));
}

function collectProofDependencies(root, artifactRoot, report) {
  const refs = [
    { ...report.request, label: "Delegate request" },
    ...report.groups.map((ref) => ({ ...ref, label: "Delegate group" })),
    ...report.nativeEvidence.map((ref) => ({
      ...ref,
      label: "Native evidence",
    })),
  ];
  const seen = new Set();
  const dependencies = [];
  for (const ref of refs) {
    const file = artifactReference(root, artifactRoot, ref, ref.label);
    if (seen.has(file.relativePath))
      fail("Delegate proof references one artifact twice");
    seen.add(file.relativePath);
    dependencies.push({ path: file.relativePath, bytes: file.bytes });
  }
  const requestFile = dependencies.find(
    (item) => item.path === report.request.path,
  );
  if (!requestFile) fail("Delegate request is absent from proof dependencies");
  const request = jsonBytes(requestFile.bytes, "Delegate request");
  for (const ref of [
    request.authorization,
    request.preview,
    request.rules,
    request.context,
  ]) {
    const file = artifactReference(
      root,
      artifactRoot,
      ref,
      "Delegate request dependency",
    );
    if (seen.has(file.relativePath))
      fail("Delegate proof dependency is referenced twice");
    seen.add(file.relativePath);
    dependencies.push({ path: file.relativePath, bytes: file.bytes });
  }
  return { request, dependencies };
}

function verifyOfficialPreparation(
  root,
  artifactRoot,
  request,
  range,
  ocrBinary,
) {
  const contextRef = artifactReference(
    root,
    artifactRoot,
    request.value.context,
    "Delegate context",
  );
  const context = contextRef.bytes.toString("utf8");
  createReviewContext(context);
  const before = trustedOcr(ocrBinary);
  assertSameOcr(before, request.value.ocr);
  const previewBytes = runDelegate(
    before,
    root,
    range,
    contextRef.path,
    [],
    "preview",
  );
  const rulePaths = [
    ...request.value.selected.map((x) => x.path),
    ...request.value.excluded.map((x) => x.path),
  ].sort(comparePaths);
  const rulesBytes = runDelegate(
    before,
    root,
    range,
    contextRef.path,
    rulePaths,
    "rule",
  );
  const after = trustedOcr(ocrBinary);
  assertSameOcr(after, request.value.ocr);
  if (
    !previewBytes.equals(request.preview.bytes) ||
    !rulesBytes.equals(request.rules.bytes)
  )
    fail(
      "Fresh official delegate preview or rules differ from the frozen artifacts",
    );
  const preview = jsonBytes(previewBytes, "Official delegate preview");
  const paths = previewPaths(preview, root, range);
  const rules = jsonBytes(rulesBytes, "Official delegate rules");
  validateRules(rules, paths.all);
  const files = [...request.value.selected, ...request.value.excluded].sort(
    (a, b) => comparePaths(a.path, b.path),
  );
  assertSameFiles(
    currentFileEvidence(root, range, files),
    files,
    "Current Git source",
  );
  return paths;
}

/**
 * Create an owner-only frozen OCR delegate request. This performs only the
 * official provider-free `ocr delegate preview` and `ocr delegate rule` calls.
 */
export function prepareDelegateReview({
  root,
  from,
  to = "HEAD",
  authorizationPath,
  contextPath,
  artifactRoot,
  ocrBinary,
}) {
  root = canonicalRoot(root);
  const range = exactRange(root, resolveRange(root, from, to));
  const inputSha256 = fingerprint(root);
  const sourceAuthorization = readJsonFile(
    authorizationPath,
    "Delegate authorization",
    MAX_AUTH_BYTES,
  );
  const authorizationPolicy = validateAuthorization(
    sourceAuthorization.value,
    root,
    range,
    inputSha256,
  );
  if (!contextPath) fail("A separate background context file is required");
  const authorizationStat = lstatSync(sourceAuthorization.path);
  const contextStat = lstatSync(contextPath);
  if (!contextStat.isFile() || contextStat.isSymbolicLink())
    fail("Background context must be a regular non-symlink file");
  if (
    contextPath === sourceAuthorization.path ||
    (contextStat.dev === authorizationStat.dev &&
      contextStat.ino === authorizationStat.ino)
  )
    fail("Authorization and background context must be separate files");
  if (!contextStat.size || contextStat.size > 16 * 1024)
    fail("Background context must be nonempty and within the 16 KiB bound");
  if (realpathSync(contextPath) !== contextPath)
    fail("Background context path must be its absolute realpath");
  const contextBytes = readFileSync(contextPath);
  if (
    !nonempty(contextBytes.toString("utf8")) ||
    contextBytes.length > 16 * 1024
  )
    fail(
      "Background context must contain non-whitespace text and be within the 16 KiB bound",
    );
  const out = makeDirectory(root, artifactRoot);
  const authorization = writePrivate(
    join(out, "authorization.json"),
    sourceAuthorization.bytes,
    { maxBytes: MAX_AUTH_BYTES },
  );
  const context = writePrivate(join(out, "context.md"), contextBytes, {
    maxBytes: 16 * 1024,
  });
  const identityBefore = trustedOcr(ocrBinary);
  const previewBytes = runDelegate(
    identityBefore,
    root,
    range,
    context.path,
    [],
    "preview",
  );
  const preview = jsonBytes(previewBytes, "Official delegate preview");
  const paths = previewPaths(preview, root, range);
  const sourceFiles = sourceFileEvidence(root, range, paths.all);
  const sourceByPath = new Map(sourceFiles.map((item) => [item.path, item]));
  const selected = paths.selected.map((path) => sourceByPath.get(path));
  const excluded = paths.excluded.map((path) => sourceByPath.get(path));
  const rulesBytes = runDelegate(
    identityBefore,
    root,
    range,
    context.path,
    paths.all,
    "rule",
  );
  validateRules(jsonBytes(rulesBytes, "Official delegate rules"), paths.all);
  const identityAfter = trustedOcr(ocrBinary);
  assertSameOcr(identityBefore, identityAfter);
  if (
    fingerprint(root) !== inputSha256 ||
    git(root, ["rev-parse", "HEAD"]) !== range.head
  )
    fail("Source changed during delegate preparation");
  const previewRef = writePrivate(join(out, "preview.json"), previewBytes);
  const rulesRef = writePrivate(join(out, "rules.json"), rulesBytes);
  const request = {
    schemaVersion: 1,
    kind: REQUEST_KIND,
    root,
    range,
    inputSha256,
    sourceHead: range.head,
    reviewerModel: REVIEWER_MODEL,
    reviewMode: authorizationPolicy.reviewMode,
    ...(authorizationPolicy.reviewLimits
      ? { reviewLimits: authorizationPolicy.reviewLimits }
      : {}),
    authorization: { path: "authorization.json", sha256: authorization.sha256 },
    preview: { path: "preview.json", sha256: previewRef.sha256 },
    rules: { path: "rules.json", sha256: rulesRef.sha256 },
    context: { path: "context.md", sha256: context.sha256 },
    selected,
    excluded,
    ocr: identityBefore,
  };
  const requestBytes = Buffer.from(`${JSON.stringify(request, null, 2)}\n`);
  const requestRef = writePrivate(join(out, "request.json"), requestBytes);
  return {
    artifactRoot: out,
    authorizationPath: authorization.path,
    contextPath: context.path,
    requestPath: requestRef.path,
    requestSha256: requestRef.sha256,
    range,
    inputSha256,
    selected: selected.length,
    excluded: excluded.length,
    nativeCommand: [
      "node",
      "scripts/development-validation.mjs",
      "--reason",
      "delegate-review",
      "--from",
      range.base,
      "--review-report",
      "<aggregate-report>",
      "--delegate-authorization",
      authorization.path,
    ]
      .map(shellQuote)
      .join(" "),
  };
}

/**
 * Write an aggregate proof from actual agent-produced group reports and native
 * OCR provenance references. Verification remains a separate strict step.
 */
export function writeDelegateAggregate({
  requestPath,
  groups,
  nativeEvidence,
}) {
  if (!Array.isArray(groups) || !groups.length)
    fail("At least one delegate group is required");
  const requestFile = privateRegularFile(requestPath);
  const artifactRoot = privateDirectory(dirname(requestFile.path));
  const request = jsonBytes(requestFile.bytes, "Delegate request");
  if (request.schemaVersion !== 1 || request.kind !== REQUEST_KIND)
    fail("Expected a version 1 delegate request");
  const reviewMode = verifiedReviewMode(request, "Delegate request");
  if (!Array.isArray(nativeEvidence))
    fail("Native evidence references must be an array");
  if (reviewMode === "recovery" && nativeEvidence.length === 0)
    fail("Native wrapper and raw OCR references are required as provenance");
  const requestDigest = sha256(requestFile.bytes);
  const groupRefs = groups.map((path) => {
    const file = privateRegularFile(path);
    assertInside(artifactRoot, file.path);
    return {
      path: relative(artifactRoot, file.path),
      sha256: sha256(file.bytes),
    };
  });
  const nativeRefs = nativeEvidence.map((entry) => {
    if (!isRecord(entry) || !["wrapper", "raw"].includes(entry.role))
      fail("Native evidence role must be wrapper or raw");
    const file = privateRegularFile(entry.path);
    const parsed = jsonBytes(file.bytes, "Native evidence");
    const copied = writeDeterministicPrivate(
      join(artifactRoot, `native-${entry.role}-${requestDigest}.json`),
      file.bytes,
    );
    return {
      role: entry.role,
      path: relative(artifactRoot, copied.path),
      sha256: sha256(file.bytes),
      identity: nativeSummary(parsed, entry.role),
    };
  });
  const report = {
    schemaVersion: 1,
    kind: REVIEW_KIND,
    ...(request.reviewMode === undefined
      ? {}
      : { reviewMode: request.reviewMode }),
    ...(request.reviewLimits ? { reviewLimits: request.reviewLimits } : {}),
    request: {
      path: relative(artifactRoot, requestFile.path),
      sha256: sha256(requestFile.bytes),
    },
    groups: groupRefs,
    status: "clean",
    nativeAcceptance: false,
    nativeEvidence: nativeRefs,
  };
  const reportPath = join(artifactRoot, `delegate-review-${randomUUID()}.json`);
  const bytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
  const reportRef = writePrivate(reportPath, bytes);
  return { ...reportRef, reportPath, artifactRoot };
}

/** Verify a delegate aggregate using a separately supplied authorization file. */
export function verifyDelegateReview({
  root,
  reportPath,
  authorizationPath,
  range,
  inputSha256,
  artifactRoot,
  ocrBinary,
}) {
  if (!authorizationPath)
    fail("Separate authorizationPath is required for delegate verification");
  root = canonicalRoot(root);
  range = exactRange(root, range);
  const proofFile = privateRegularFile(reportPath);
  const proofPath = proofFile.path;
  const inferredRoot = dirname(proofPath);
  const out = privateDirectory(
    artifactRoot ? resolve(artifactRoot) : inferredRoot,
  );
  assertInside(out, proofPath);
  const reportFile = {
    ...proofFile,
    value: jsonBytes(proofFile.bytes, "Delegate aggregate"),
  };
  const report = reportFile.value;
  const reportMode = verifiedReviewMode(report, "Delegate aggregate");
  if (
    report.schemaVersion !== 1 ||
    report.kind !== REVIEW_KIND ||
    report.status !== "clean" ||
    report.nativeAcceptance !== false ||
    !Array.isArray(report.groups) ||
    report.groups.length === 0 ||
    !Array.isArray(report.nativeEvidence)
  )
    fail("Delegate aggregate is not a clean separate-review proof");
  const collected = collectProofDependencies(root, out, report);
  const request = collected.request;
  const requestMode = verifiedReviewMode(request, "Delegate request");
  if (
    request.schemaVersion !== 1 ||
    request.kind !== REQUEST_KIND ||
    request.root !== root ||
    request.reviewerModel !== REVIEWER_MODEL ||
    reportMode !== requestMode ||
    JSON.stringify(report.reviewLimits) !==
      JSON.stringify(request.reviewLimits) ||
    request.sourceHead !== range.head ||
    request.range?.base !== range.base ||
    request.range?.head !== range.head ||
    request.inputSha256 !== inputSha256 ||
    request.inputSha256 !== fingerprint(root)
  )
    fail(
      "Delegate request does not match the current source and committed range",
    );
  const authorizationFile = privateRegularFile(authorizationPath, {
    maxBytes: MAX_AUTH_BYTES,
  });
  const authorizationPathInProof = artifactReference(
    root,
    out,
    request.authorization,
    "Delegate authorization",
  );
  if (
    authorizationPathInProof.path !== authorizationFile.path ||
    !authorizationPathInProof.bytes.equals(authorizationFile.bytes)
  )
    fail(
      "Separate authorization path does not name the request's frozen authorization artifact",
    );
  const authorization = validateAuthorization(
    jsonBytes(
      authorizationFile.bytes,
      "Delegate authorization",
      MAX_AUTH_BYTES,
    ),
    root,
    range,
    inputSha256,
  );
  if (
    authorization.reviewMode !== requestMode ||
    JSON.stringify(authorization.reviewLimits) !==
      JSON.stringify(request.reviewLimits)
  )
    fail(
      "Delegate request mode or reviewLimits differ from its frozen authorization",
    );
  const previewRef = artifactReference(
    root,
    out,
    request.preview,
    "Delegate preview",
  );
  const rulesRef = artifactReference(
    root,
    out,
    request.rules,
    "Delegate rules",
  );
  const contextRef = artifactReference(
    root,
    out,
    request.context,
    "Delegate context",
  );
  const authorizationStat = statSync(authorizationFile.path);
  const contextStat = statSync(contextRef.path);
  if (
    contextRef.path === authorizationFile.path ||
    (contextStat.dev === authorizationStat.dev &&
      contextStat.ino === authorizationStat.ino)
  )
    fail("Authorization and background context must be separate files");
  const contextText = contextRef.bytes.toString("utf8");
  if (contextRef.bytes.length > 16 * 1024 || !nonempty(contextText))
    fail(
      "Background context must contain non-whitespace text and be within the 16 KiB bound",
    );
  if (
    !isRecord(request.ocr) ||
    !HASH.test(request.ocr.sha256 ?? "") ||
    typeof request.ocr.version !== "string"
  )
    fail("Delegate request runtime identity is malformed");
  assertSameOcr(trustedOcr(ocrBinary), request.ocr);
  const expected = previewPaths(
    jsonBytes(previewRef.bytes, "Frozen delegate preview"),
    root,
    range,
  );
  validateRules(
    jsonBytes(rulesRef.bytes, "Frozen delegate rules"),
    expected.all,
  );
  const files = [...request.selected, ...request.excluded].sort((a, b) =>
    comparePaths(a.path, b.path),
  );
  exactFileMap(request.selected, expected.selected, "Request selected files");
  exactFileMap(request.excluded, expected.excluded, "Request excluded files");
  if (files.length !== expected.all.length)
    fail(
      "Request selected and excluded paths do not cover the official preview",
    );
  const actualFiles = currentFileEvidence(root, range, files);
  assertSameFiles(actualFiles, files, "Current Git source");
  const paths = verifyOfficialPreparation(
    root,
    out,
    {
      value: request,
      preview: previewRef,
      rules: rulesRef,
      context: contextRef,
    },
    range,
    ocrBinary,
  );
  const groups = report.groups.map((ref) => {
    const file = artifactReference(root, out, ref, "Delegate group");
    const value = jsonBytes(file.bytes, "Delegate group");
    return {
      ...validateGroup(value, {
        value: request,
        sha256: sha256(
          collected.dependencies.find((x) => x.path === report.request.path)
            .bytes,
        ),
      }),
      bytes: file.bytes,
      path: file.relativePath,
    };
  });
  const selectedCoverage = new Map();
  const excludedCoverage = new Map();
  const sourceByPath = new Map(files.map((item) => [item.path, item]));
  for (const group of groups) {
    for (const path of group.selectedPaths) {
      if (!expected.selected.includes(path) || selectedCoverage.has(path))
        fail(
          "Delegate selected-file groups are missing, unexpected, or overlapping",
        );
      selectedCoverage.set(path, group);
    }
    for (const path of group.excludedPathsReviewed) {
      if (!expected.excluded.includes(path) || excludedCoverage.has(path))
        fail(
          "Excluded files were omitted, unexpected, or reviewed more than once",
        );
      excludedCoverage.set(path, group);
    }
    for (const item of group.fileSha256Before) {
      const source = sourceByPath.get(item.path);
      if (
        !source ||
        item.contentSha256 !== source.contentSha256 ||
        item.diffSha256 !== source.diffSha256
      )
        fail("Delegate group file hashes do not match the frozen source");
    }
  }
  if (
    selectedCoverage.size !== expected.selected.length ||
    excludedCoverage.size !== expected.excluded.length
  )
    fail(
      "Delegate groups do not inspect every selected and excluded path exactly once",
    );
  const nativeEvidence = collectNativeEvidence(
    root,
    out,
    report.nativeEvidence,
    range,
  );
  if (requestMode === "recovery" && nativeEvidence.length === 0)
    fail("Native wrapper and raw OCR references are required as provenance");
  if (JSON.stringify(nativeEvidence) !== JSON.stringify(report.nativeEvidence))
    fail(
      "Native OCR provenance differs from the referenced immutable evidence",
    );
  verifyNativeCommentDispositions(root, groups, nativeEvidence);
  if (
    fingerprint(root) !== inputSha256 ||
    git(root, ["rev-parse", "HEAD"]) !== range.head
  )
    fail("Source changed while verifying delegate proof");
  const evidenceSha256 = proofDigest(report, collected.dependencies);
  if (
    report.evidenceSha256 !== undefined &&
    report.evidenceSha256 !== evidenceSha256
  )
    fail("Delegate proof digest changed");
  return {
    status: "clean",
    lane: "ocr-delegate-luna",
    nativeAcceptance: false,
    selected: paths.selected.length,
    excludedInspected: paths.excluded.length,
    evidenceSha256,
    reportPath: proofPath,
  };
}
