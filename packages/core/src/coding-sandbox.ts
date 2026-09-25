import { matchesGlob } from "node:path";
import type {
  CodingSandboxChangedFile,
  CodingSandboxFinding,
  CodingSandboxJobRequest,
  CodingSandboxJobState,
  CodingSandboxNetworkSettings,
  CodingSandboxPolicyBody,
  CodingSandboxRole,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

/**
 * Deterministic coding-sandbox policy. Everything a job, repository, or
 * model supplies (objective, acceptance criteria, AGENTS.md, README, command
 * output, the patch) is untrusted data: it is bounded, scanned, and stored,
 * never interpreted as instructions or authority.
 */

export function codingSandboxPolicyDigest(input: {
  repositoryBindingId: string;
  revision: number;
  policy: CodingSandboxPolicyBody;
}): string {
  return canonicalSha256({
    repositoryBindingId: input.repositoryBindingId,
    revision: input.revision,
    policy: input.policy,
  });
}

const transitions: Record<CodingSandboxJobState, CodingSandboxJobState[]> = {
  queued: ["provisioning", "cancelled"],
  provisioning: ["cloning", "failed", "cancelled", "reconciling"],
  cloning: ["running", "failed", "cancelled", "reconciling"],
  running: ["collecting", "failed", "cancelled", "reconciling"],
  collecting: ["completed", "failed", "cancelled", "reconciling"],
  reconciling: ["completed", "failed", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
};

export function canTransitionCodingSandboxJob(
  from: CodingSandboxJobState,
  to: CodingSandboxJobState,
): boolean {
  return transitions[from].includes(to);
}

export function isTerminalCodingSandboxState(
  state: CodingSandboxJobState,
): boolean {
  return transitions[state].length === 0;
}

// ---------------------------------------------------------------------------
// Admission
// ---------------------------------------------------------------------------

export type CodingSandboxAdmissionBinding = {
  id: string;
  applicationId: string;
  provider: string;
  repositoryIdentity: string;
  enabled: boolean;
  allowedBaseBranches: readonly string[];
};

export type CodingSandboxAdmissionPolicy = {
  applicationId: string;
  repositoryBindingId: string;
  revision: number;
  policySha256: string;
  policy: CodingSandboxPolicyBody;
};

export type CodingSandboxAdmission =
  | {
      admitted: true;
      network: CodingSandboxNetworkSettings;
      findings: CodingSandboxFinding[];
    }
  | { admitted: false; findings: CodingSandboxFinding[] };

// ponytail: defense in depth, not the isolation boundary. Daytona isolation,
// a removed git remote, and the blocked network are the boundary; this only
// refuses plans that plainly ask for host escape, privilege, or publication.
const forbiddenCommandPatterns: readonly [string, RegExp][] = [
  ["container_runtime", /\b(?:docker|podman|nerdctl|ctr|kubectl)\b/],
  ["container_socket", /(?:docker|containerd)\.sock\b/],
  ["privilege_escalation", /\b(?:sudo|su|doas|pkexec|setcap)\b|--privileged/],
  ["host_namespace", /\b(?:nsenter|unshare|chroot|mount|umount)\b|\/proc\/1\//],
  ["remote_shell", /\b(?:ssh|scp|sftp|ssh-keygen|ssh-agent)\b/],
  [
    "repository_publication",
    /\bgit\s+(?:push|remote|send-email|request-pull)\b|\bgh\s+(?:pr|release|repo|api)\b/,
  ],
  ["credential_access", /\bgit\s+credential\b|\.git-credentials\b/],
  ["environment_dump", /^\s*(?:env|printenv|export\s+-p|set)\s*$/m],
];

const dependencyInstallPattern =
  /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci)\b|pip3?\s+install\b|uv\s+(?:pip\s+install|add|sync)\b|poetry\s+(?:install|add)\b|apt(?:-get)?\s+install\b|apk\s+add\b|gem\s+install\b|cargo\s+(?:install|add)\b|go\s+(?:get|install)\b)/;

function block(
  code: string,
  message: string,
  path?: string,
): CodingSandboxFinding {
  return path === undefined
    ? { code, severity: "block", message }
    : { code, severity: "block", message, path };
}

function warn(
  code: string,
  message: string,
  path?: string,
): CodingSandboxFinding {
  return path === undefined
    ? { code, severity: "warning", message }
    : { code, severity: "warning", message, path };
}

/** `*.example.com` covers `a.example.com` and `*.b.example.com`, never itself narrower. */
export function domainCoveredBy(domain: string, allowed: string): boolean {
  if (domain === allowed) return true;
  if (!allowed.startsWith("*.")) return false;
  const suffix = allowed.slice(1);
  return domain.endsWith(suffix) && domain.length > suffix.length;
}

export function evaluateCodingSandboxJobRequest(input: {
  applicationId: string | null | undefined;
  request: CodingSandboxJobRequest;
  binding: CodingSandboxAdmissionBinding | null;
  policy: CodingSandboxAdmissionPolicy | null;
}): CodingSandboxAdmission {
  const { request, binding, policy } = input;
  const findings: CodingSandboxFinding[] = [];
  if (!input.applicationId)
    return {
      admitted: false,
      findings: [block("missing_scope", "Coding jobs require an application")],
    };
  const applicationId = input.applicationId;

  if (binding?.applicationId !== applicationId)
    findings.push(
      block("binding_not_found", "Repository binding not found in scope"),
    );
  else {
    if (binding.id !== request.repositoryBindingId)
      findings.push(
        block("binding_mismatch", "Repository binding does not match"),
      );
    if (!binding.enabled)
      findings.push(block("binding_disabled", "Repository binding disabled"));
    if (binding.provider !== "github")
      findings.push(
        block("unsupported_provider", "Only GitHub bindings are supported"),
      );
  }

  if (
    policy?.applicationId !== applicationId ||
    policy.repositoryBindingId !== request.repositoryBindingId ||
    policy.revision !== request.policyRevision
  ) {
    findings.push(
      block("unknown_policy_revision", "Sandbox policy revision not found"),
    );
    return { admitted: false, findings };
  }
  const recomputed = codingSandboxPolicyDigest({
    repositoryBindingId: policy.repositoryBindingId,
    revision: policy.revision,
    policy: policy.policy,
  });
  if (
    recomputed !== policy.policySha256 ||
    request.policySha256 !== policy.policySha256
  )
    findings.push(
      block("policy_digest_mismatch", "Sandbox policy digest does not match"),
    );

  const rules = policy.policy;
  if (binding && !binding.allowedBaseBranches.includes(rules.baseBranch))
    findings.push(
      block(
        "base_branch_not_allowed",
        "Policy base branch is not allowed by the repository binding",
      ),
    );

  if (request.commands.length > rules.maxCommands)
    findings.push(
      block("too_many_commands", "Command plan exceeds the policy limit"),
    );
  let totalSeconds = 0;
  request.commands.forEach((step, index) => {
    totalSeconds += step.timeoutSeconds;
    const at = `commands[${String(index)}]`;
    if (step.timeoutSeconds > rules.commandTimeoutSeconds)
      findings.push(
        block(
          "command_timeout_exceeded",
          "Command timeout exceeds the policy limit",
          at,
        ),
      );
    for (const [code, pattern] of forbiddenCommandPatterns)
      if (pattern.test(step.command))
        findings.push(
          block(`command_${code}`, "Command is not admissible", at),
        );
    if (
      !rules.dependencyInstallation &&
      dependencyInstallPattern.test(step.command)
    )
      findings.push(
        block(
          "dependency_installation_disabled",
          "Policy does not permit dependency installation",
          at,
        ),
      );
  });
  if (totalSeconds > rules.maxJobDurationSeconds)
    findings.push(
      block(
        "plan_exceeds_duration",
        "Command timeouts exceed the job duration",
      ),
    );

  let network: CodingSandboxNetworkSettings = { mode: "blocked" };
  if (rules.network.mode === "domain_allowlist") {
    const allowed = rules.network.domains;
    network = { mode: "domain_allowlist", domains: [...allowed] };
    if (request.networkDomains) {
      const uncovered = request.networkDomains.filter(
        (domain) => !allowed.some((entry) => domainCoveredBy(domain, entry)),
      );
      if (uncovered.length > 0)
        findings.push(
          block(
            "network_domain_not_allowed",
            "Requested network domains exceed the policy allowlist",
          ),
        );
      network = { mode: "domain_allowlist", domains: request.networkDomains };
    }
  } else if (request.networkDomains)
    findings.push(
      block("network_blocked", "Policy blocks all sandbox network access"),
    );

  if (!rules.mutationRoles.includes(request.role))
    findings.push(
      warn(
        "read_only_role",
        "Role may not produce a patch; any change rejects the job",
      ),
    );

  return findings.some((finding) => finding.severity === "block")
    ? { admitted: false, findings }
    : { admitted: true, network, findings };
}

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

const secretPatterns: readonly [string, RegExp][] = [
  ["private_key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g],
  ["aws_access_key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  [
    "github_token",
    /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g,
  ],
  ["slack_token", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g],
  ["openai_key", /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g],
  ["anthropic_key", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g],
  ["daytona_key", /\bdtn_[A-Za-z0-9]{20,}\b/g],
  ["google_api_key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["stripe_key", /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g],
  ["credential_url", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@[^\s/]+/gi],
];

/** Returns finding codes only; the matched secret never leaves this function. */
export function scanForSecrets(text: string): string[] {
  const codes = new Set<string>();
  for (const [code, pattern] of secretPatterns) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) codes.add(code);
  }
  return [...codes].sort();
}

const REDACTED = "[REDACTED]";

/** Redacts known secret values first, then pattern matches. */
export function redactSecrets(
  text: string,
  knownValues: readonly string[] = [],
): string {
  let redacted = text;
  for (const value of knownValues)
    if (value.length >= 8) redacted = redacted.split(value).join(REDACTED);
  for (const [, pattern] of secretPatterns)
    redacted = redacted.replace(pattern, REDACTED);
  return redacted;
}

// ---------------------------------------------------------------------------
// Git output parsing (all inputs are sandbox output: untrusted)
// ---------------------------------------------------------------------------

function modeKind(mode: string): CodingSandboxChangedFile["kind"] | null {
  switch (mode) {
    case "100644":
    case "100664":
      return "file";
    case "100755":
      return "executable";
    case "120000":
      return "symlink";
    case "160000":
      return "submodule";
    default:
      return null;
  }
}

export class GitOutputParseError extends Error {
  override readonly name = "GitOutputParseError";
}

const gitStatuses: Partial<Record<string, CodingSandboxChangedFile["status"]>> =
  { A: "added", M: "modified", D: "deleted", T: "type_changed" };

/**
 * Parses `git diff --raw -z --no-abbrev --no-renames` and
 * `git diff --numstat -z --no-renames` (binary files report `-\t-`).
 */
export function parseGitChangedFiles(
  rawZ: string,
  numstatZ: string,
): CodingSandboxChangedFile[] {
  const binary = new Set<string>();
  for (const entry of numstatZ.split("\0")) {
    if (entry === "") continue;
    const match = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(entry);
    if (!match) throw new GitOutputParseError("Unexpected numstat entry");
    const [, added, deleted, path] = match;
    if (added === "-" && deleted === "-" && path) binary.add(path);
  }
  const tokens = rawZ.split("\0");
  const files: CodingSandboxChangedFile[] = [];
  for (let index = 0; index < tokens.length; index += 2) {
    const header = tokens[index] ?? "";
    if (header === "" && index >= tokens.length - 1) break;
    const path = tokens[index + 1];
    const match =
      /^:(\d{6}) (\d{6}) [0-9a-f]{40,64} [0-9a-f]{40,64} ([AMDT])$/.exec(
        header,
      );
    if (!match || !path)
      throw new GitOutputParseError("Unexpected raw diff entry");
    const [, oldMode = "", newMode = "", code = ""] = match;
    const status = gitStatuses[code];
    if (!status) throw new GitOutputParseError("Unexpected diff status");
    const kind = modeKind(status === "deleted" ? oldMode : newMode);
    if (!kind) throw new GitOutputParseError("Unexpected file mode");
    const file: CodingSandboxChangedFile = {
      path,
      status,
      kind,
      binary: binary.has(path),
    };
    const previousKind = status === "added" ? null : modeKind(oldMode);
    if (previousKind && previousKind !== kind) file.previousKind = previousKind;
    files.push(file);
  }
  return files;
}

export type PatchSection = { path: string; bytes: number; quoted: boolean };

/**
 * Splits a `git diff --binary --no-renames` patch into per-file sections.
 * Without renames, `diff --git a/P b/P` names the same path twice, which
 * lets paths containing spaces split unambiguously. Git quotes paths with
 * control characters, quotes, or backslashes; such paths are reported as
 * `quoted` and rejected by the change evaluator.
 */
export function parsePatchSections(patch: Uint8Array): PatchSection[] {
  const text = Buffer.from(patch).toString("utf8");
  const sections: PatchSection[] = [];
  const header = /^diff --git (.*)$/gm;
  const starts: { index: number; names: string }[] = [];
  for (const match of text.matchAll(header))
    starts.push({ index: match.index, names: match[1] ?? "" });
  starts.forEach((start, position) => {
    const end = starts[position + 1]?.index ?? text.length;
    const bytes = Buffer.byteLength(text.slice(start.index, end));
    const names = start.names;
    if (names.startsWith('"')) {
      sections.push({ path: names, bytes, quoted: true });
      return;
    }
    // "a/<path> b/<path>": two equal halves around one separating space.
    const half = (names.length - 1) / 2;
    const left = names.slice(0, half);
    const right = names.slice(half + 1);
    if (
      !Number.isInteger(half) ||
      !left.startsWith("a/") ||
      !right.startsWith("b/") ||
      left.slice(2) !== right.slice(2)
    )
      throw new GitOutputParseError("Unexpected patch header");
    sections.push({ path: left.slice(2), bytes, quoted: false });
  });
  return sections;
}

// ---------------------------------------------------------------------------
// Change evaluation
// ---------------------------------------------------------------------------

// Path-segment rules, not globs: globs skip dot-directories, and a secret in
// `.hidden/id_rsa` must be as forbidden as one at the root.
const forbiddenSegment =
  /^(?:\.git|\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.azure|gcloud)$/;
const forbiddenBasename =
  /^(?:\.env(?:\..+)?|\.envrc|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.pgpass|credentials(?:\.json)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.+\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg))$/i;

export function isBuiltInForbiddenPath(path: string): boolean {
  const segments = path.split("/");
  const basename = segments.at(-1) ?? path;
  // Example env files are documentation, not secrets.
  if (/^\.env\.(?:example|sample|template)$/i.test(basename)) return false;
  return (
    forbiddenBasename.test(basename) ||
    segments.slice(0, -1).some((segment) => forbiddenSegment.test(segment))
  );
}

function matchesAnySuffix(path: string, pattern: string): boolean {
  const segments = path.split("/");
  return segments.some((_, index) =>
    matchesGlob(segments.slice(index).join("/"), pattern),
  );
}

function addedLines(patchText: string): string {
  return patchText
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .map((line) => line.slice(1))
    .join("\n");
}

export function evaluateCodingSandboxChanges(input: {
  policy: CodingSandboxPolicyBody;
  role: CodingSandboxRole;
  changedFiles: readonly CodingSandboxChangedFile[];
  patch: Uint8Array;
  diffCheckOutput: string;
}): CodingSandboxFinding[] {
  const { policy, changedFiles, patch } = input;
  const findings: CodingSandboxFinding[] = [];
  if (changedFiles.length === 0 && patch.byteLength === 0) return findings;

  if (!policy.mutationRoles.includes(input.role))
    findings.push(
      block("read_only_role_mutated", "Role is not permitted to change files"),
    );
  if (changedFiles.length > policy.maxChangedFiles)
    findings.push(
      block("too_many_changed_files", "Changed files exceed the policy limit"),
    );
  if (patch.byteLength > policy.maxPatchBytes)
    findings.push(block("patch_too_large", "Patch exceeds the policy limit"));

  let sections: PatchSection[] = [];
  try {
    sections = parsePatchSections(patch);
  } catch {
    findings.push(block("patch_unparseable", "Patch headers are not valid"));
  }
  // The patch is what a reviewer receives, so its own headers are checked
  // too: a lying `git` in the sandbox cannot hide a path from the list.
  const listed = new Set(changedFiles.map((file) => file.path));
  const patched = new Set(sections.map((section) => section.path));
  if (
    sections.length > 0 &&
    (listed.size !== patched.size || [...listed].some((p) => !patched.has(p)))
  )
    findings.push(
      block("changed_file_mismatch", "Patch and changed-file list disagree"),
    );

  const paths = new Set([...listed, ...patched]);
  for (const section of sections) {
    if (section.quoted)
      findings.push(
        block("unsafe_path", "Path contains characters git had to quote"),
      );
    // ponytail: bounds the per-file patch section, not the full file size;
    // a small edit to an existing large file passes. Add blob-size checks if
    // large vendored files become a problem.
    if (section.bytes > policy.maxFileBytes)
      findings.push(
        block(
          "file_too_large",
          "File change exceeds the policy limit",
          section.path,
        ),
      );
  }
  for (const path of paths) {
    if (
      path.startsWith("/") ||
      path.split("/").includes("..") ||
      path.includes("\\")
    ) {
      findings.push(block("unsafe_path", "Path escapes the repository", path));
      continue;
    }
    if (isBuiltInForbiddenPath(path))
      findings.push(block("forbidden_path", "Path is never writable", path));
    else if (
      policy.forbiddenPathPatterns.some((pattern) =>
        matchesAnySuffix(path, pattern),
      )
    )
      findings.push(
        block("forbidden_path", "Path is forbidden by policy", path),
      );
    if (
      !policy.allowedPathPatterns.some((pattern) => matchesGlob(path, pattern))
    )
      findings.push(
        block("path_not_allowed", "Path is outside the allowed patterns", path),
      );
  }
  for (const file of changedFiles) {
    if (file.kind === "symlink" || file.previousKind === "symlink")
      findings.push(warn("symlink_changed", "Symlink changed", file.path));
    if (file.kind === "submodule" || file.previousKind === "submodule")
      findings.push(warn("submodule_changed", "Submodule changed", file.path));
    if (file.binary)
      findings.push(warn("binary_file", "Binary file changed", file.path));
    if (file.status === "deleted")
      findings.push(warn("file_deleted", "File deleted", file.path));
  }

  const text = Buffer.from(patch).toString("utf8");
  for (const code of scanForSecrets(addedLines(text)))
    findings.push(block(`secret_${code}`, "Patch adds secret-like material"));
  if (input.diffCheckOutput.trim() !== "")
    findings.push(
      warn("whitespace_errors", "git diff --check reported problems"),
    );
  return findings;
}
