import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const severities = ["critical", "high", "medium", "low", "info", "unknown"];

export class ReviewImportError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const fail = (code) => {
  throw new ReviewImportError(code);
};
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const inside = (root, path) => {
  const rel = relative(root, path);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
};

function readBounded(path, root, missingAllowed = false) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > MAX_ARTIFACT_BYTES)
      fail("invalid_artifact");
    const real = realpathSync(path);
    if (real !== path || !inside(root, real)) fail("scope_mismatch");
    const bytes = readFileSync(real);
    if (bytes.length > MAX_ARTIFACT_BYTES) fail("invalid_artifact");
    return bytes;
  } catch (error) {
    if (error instanceof ReviewImportError) throw error;
    if (missingAllowed && error?.code === "ENOENT") return null;
    fail("invalid_artifact");
  }
}

function parse(bytes) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("invalid_artifact");
  }
}

function tokens(metrics) {
  const map = {
    input: "input_tokens",
    output: "output_tokens",
    cacheRead: "cache_read_tokens",
    total: "total_tokens",
  };
  const result = Object.fromEntries(
    Object.entries(map).map(([key, field]) => {
      const value = metrics[field];
      if (
        value !== undefined &&
        value !== null &&
        (!Number.isSafeInteger(value) || value < 0)
      )
        fail("invalid_usage");
      return [key, value ?? null];
    }),
  );
  return result;
}

function artifactSession(wrapper, raw) {
  const values = [
    wrapper.result?.sessionId,
    raw?.session_id,
    raw?.manifest?.run_id,
  ].filter((value) => value !== undefined && value !== null);
  if (
    values.some(
      (value) =>
        typeof value !== "string" ||
        !value.trim() ||
        value.length > 256 ||
        [...value].some((char) => {
          const code = char.codePointAt(0);
          return code <= 31 || code === 127;
        }),
    )
  )
    fail("invalid_session");
  if (new Set(values).size > 1) fail("foreign_session");
  return values[0] ?? null;
}

function validateRange(wrapper, raw) {
  const { base, head } = wrapper.range ?? {};
  if (
    typeof base !== "string" ||
    !SHA.test(base) ||
    typeof head !== "string" ||
    !SHA.test(head)
  )
    fail("invalid_range");
  if (!raw) return;
  const input = raw.manifest?.input;
  if (!object(input)) fail("invalid_range");
  const rawBase = input.resolved_base;
  const rawHead = input.resolved_head;
  if (
    typeof rawBase !== "string" ||
    !SHA.test(rawBase) ||
    typeof rawHead !== "string" ||
    !SHA.test(rawHead)
  )
    fail("invalid_range");
  if (rawBase !== base || rawHead !== head) fail("foreign_range");
}

function validateRawStatus(raw) {
  if (!raw) return;
  if (
    typeof raw.status !== "string" ||
    !raw.status.trim() ||
    raw.status.length > 64 ||
    [...raw.status].some((char) => {
      const code = char.codePointAt(0);
      return code <= 31 || code === 127;
    })
  )
    fail("invalid_raw_status");
}

function status(value) {
  if (value === "clean" || value === "findings") return value;
  if (value === "incomplete" || value === "partial") return "incomplete";
  if (value === "failed" || value === "invalid") return value;
  if (value === "stale") return "invalid";
  if (value === "not_reviewed") return "incomplete";
  fail("invalid_status");
}

function findingCounts(raw) {
  if (!Array.isArray(raw.comments)) return null;
  const result = Object.fromEntries(severities.map((key) => [key, 0]));
  for (const comment of raw.comments) {
    if (!object(comment)) fail("invalid_artifact");
    const severity =
      typeof comment.severity === "string"
        ? comment.severity.toLowerCase()
        : "unknown";
    result[severities.includes(severity) ? severity : "unknown"] += 1;
  }
  return result;
}

export function normalizeReviewArtifacts({
  reportPath,
  repositoryRoot,
  observedAt,
}) {
  const root = realpathSync(repositoryRoot);
  const requested = resolve(reportPath);
  if (!isAbsolute(reportPath) || !inside(root, requested))
    fail("scope_mismatch");
  let reportReal;
  try {
    reportReal = realpathSync(requested);
  } catch {
    fail("invalid_artifact");
  }
  if (reportReal !== requested || !inside(root, reportReal))
    fail("scope_mismatch");
  const wrapperBytes = readBounded(reportReal, root);
  const rawPath = resolve(reportReal, "../ocr.json");
  const rawBytes = readBounded(rawPath, root, true);
  const wrapper = parse(wrapperBytes);
  if (
    !object(wrapper) ||
    wrapper.schemaVersion !== 1 ||
    wrapper.kind !== "ocr-review" ||
    !object(wrapper.result) ||
    !object(wrapper.range) ||
    wrapper.result.status === "preview_only" ||
    wrapper.result.status === "groups"
  )
    fail("unsupported_report");
  const wrapperStatus = status(wrapper.result.status);
  const raw = rawBytes ? parse(rawBytes) : null;
  if (raw && !object(raw)) fail("invalid_artifact");
  validateRawStatus(raw);
  validateRange(wrapper, raw);
  const sessionId = artifactSession(wrapper, raw);
  let counts = raw ? findingCounts(raw) : null;
  let finalStatus = wrapperStatus;
  if (!raw || !sessionId) counts = null;

  if (wrapperStatus === "clean" || wrapperStatus === "findings") {
    if (
      !raw ||
      !sessionId ||
      raw.status !== "complete" ||
      !Array.isArray(raw.comments)
    )
      fail("contradictory_status");
    if (
      (wrapperStatus === "clean" && raw.comments.length !== 0) ||
      (wrapperStatus === "findings" && raw.comments.length === 0)
    )
      fail("contradictory_status");
  }

  if (wrapperStatus !== "failed" && wrapperStatus !== "invalid") {
    if (raw?.status === "failed" || raw?.status === "invalid")
      finalStatus = raw.status;
    else if (wrapperStatus === "incomplete" || raw?.status === "partial")
      finalStatus = "incomplete";
  }
  let usage = null;
  const metrics = wrapper.result.metrics;
  if (metrics !== undefined && metrics !== null) {
    if (!object(metrics)) fail("invalid_usage");
    const normalized = tokens(metrics);
    const hasReportedTokens = Object.values(normalized).some(
      (value) => value !== null,
    );
    if (raw && sessionId && hasReportedTokens)
      usage = { sourceId: sessionId, tokens: normalized };
  }
  const provenanceSha256 = createHash("sha256")
    .update(wrapperBytes)
    .update("\0")
    .update(rawBytes ?? Buffer.from("raw-missing"))
    .digest("hex");
  return {
    reportPath: reportReal,
    observedAt,
    status: finalStatus,
    counts,
    usage,
    provenanceSha256,
  };
}
