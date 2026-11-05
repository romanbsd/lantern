import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertRepositoryScope,
  readProfile,
  resolveProfilePaths,
  WorkflowError,
} from "./workflow.mjs";

const CLAIM_TTL_MS = 60 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 2 * 60 * 1000;
const PROFILE_NAME = "workflow-profile.json";
const TASK_ID_PATTERN = /^[1-9][0-9]{0,8}$/;
const SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MANIFEST_FILENAME_PATTERN =
  /^[1-9][0-9]{0,8}-[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.json$/;
const MANIFEST_FIELDS = [
  "version",
  "projectId",
  "primaryRepositoryRoot",
  "taskId",
  "session",
  "branch",
  "path",
  "baseSHA",
  "profilePath",
  "claim",
  "createdAt",
];

export class WorktreeError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "WorktreeError";
    this.code = code;
    this.details = details;
  }
}

const fail = (code, details) => {
  throw new WorktreeError(code, details);
};
const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function run(command, args, cwd, options = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeout ?? 10000,
  });
  if (result.error || result.status !== 0)
    fail(options.code ?? "command_failed", {
      command,
      args,
      status: result.status,
    });
  return (result.stdout ?? "").trim();
}

function realpathOrFail(path, code = "unsafe_path") {
  try {
    return realpathSync(path);
  } catch {
    fail(code);
  }
}

function existsIncludingSymlink(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    fail("unsafe_path");
  }
}

function inside(parent, child) {
  const rel = relative(parent, child);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

function assertPathAncestorsStayInside(root, target) {
  const normalizedRoot = realpathOrFail(root);
  if (!inside(normalizedRoot, resolve(target))) fail("unsafe_path");
  let cursor = dirname(resolve(target));
  while (inside(normalizedRoot, cursor) && cursor !== normalizedRoot) {
    if (existsIncludingSymlink(cursor)) {
      const actual = realpathOrFail(cursor);
      if (!inside(normalizedRoot, actual)) fail("unsafe_path");
      cursor = dirname(cursor);
    } else {
      cursor = dirname(cursor);
    }
  }
  if (cursor !== normalizedRoot) fail("unsafe_path");
}

function safeNames(taskId, session, baseSHA) {
  if (!TASK_ID_PATTERN.test(String(taskId))) fail("invalid_task_id");
  if (typeof session !== "string" || !SESSION_PATTERN.test(session))
    fail("invalid_session");
  if (
    typeof baseSHA !== "string" ||
    !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(baseSHA)
  )
    fail("invalid_base_sha");
}

function loadPrimary(profilePath, cwd = process.cwd()) {
  const profile = readProfile(profilePath);
  const root = assertRepositoryScope(profile, cwd);
  return { profile, root };
}

function ensureIgnored(root, path) {
  const result = spawnSync("git", ["check-ignore", "--quiet", "--", path], {
    cwd: root,
    encoding: "utf8",
    stdio: "ignore",
    timeout: 5000,
  });
  if (result.error || result.status !== 0) fail("managed_paths_not_ignored");
}

function readCanonicalTask(taskId, boardDir) {
  const output = run(
    "kanban-md",
    ["show", String(taskId), "--dir", boardDir, "--json"],
    process.cwd(),
    {
      code: "task_lookup_failed",
      timeout: 10000,
    },
  );
  try {
    return JSON.parse(output);
  } catch {
    fail("task_lookup_failed");
  }
}

function validateClaim(task, taskId, session, now = Date.now()) {
  if (
    !isObject(task) ||
    String(task.id) !== String(taskId) ||
    task.status !== "in-progress" ||
    task.claimed_by !== session ||
    typeof task.claimed_at !== "string"
  )
    fail("claim_invalid");
  const claimedAt = Date.parse(task.claimed_at);
  if (!Number.isFinite(claimedAt)) fail("claim_invalid");
  const age = now - claimedAt;
  if (age < -CLOCK_TOLERANCE_MS || age > CLAIM_TTL_MS) fail("claim_expired");
  return {
    id: String(taskId),
    status: task.status,
    claimedBy: session,
    claimedAt: task.claimed_at,
  };
}

function assertManagedDirectories(profile, root) {
  const treeRoot = join(root, ".worktrees", "sol-luna");
  assertPathAncestorsStayInside(root, join(treeRoot, "placeholder"));
  const metadataRoot = resolveProfilePaths({
    ...profile,
    repositoryRoot: root,
  }).artifactsRoot;
  if (existsSync(metadataRoot) && !inside(root, realpathOrFail(metadataRoot)))
    fail("unsafe_path");
  ensureIgnored(root, ".worktrees/");
  ensureIgnored(root, `${profile.paths.artifactsDir}/`);
  return { treeRoot, metadataRoot };
}

function writeExclusive(path, content, mode = 0o600) {
  const fd = openSync(path, "wx", mode);
  try {
    writeFileSync(fd, content, "utf8");
    closeSync(fd);
  } catch (error) {
    try {
      closeSync(fd);
    } catch {
      // The original write error is the useful failure.
    }
    throw error;
  }
}

function withProvisionLock(metadataRoot, operation) {
  const lockPath = join(metadataRoot, "worktree-provision.lock");
  let fd;
  try {
    fd = openSync(lockPath, "wx", 0o600);
  } catch {
    fail("provision_lock_exists");
  }
  try {
    writeFileSync(fd, `${process.pid}\n`, "utf8");
    return operation();
  } finally {
    closeSync(fd);
    unlinkSync(lockPath);
  }
}

function verifyBase(root, baseSHA) {
  const resolved = run(
    "git",
    ["rev-parse", "--verify", `${baseSHA}^{commit}`],
    root,
    {
      code: "base_commit_invalid",
    },
  );
  if (resolved.toLowerCase() !== baseSHA.toLowerCase())
    fail("base_commit_invalid");
  return resolved;
}

function assertNoBranch(root, branch) {
  const result = spawnSync(
    "git",
    ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
    {
      cwd: root,
      encoding: "utf8",
      stdio: "ignore",
      timeout: 5000,
    },
  );
  if (result.error) fail("git_state_unavailable");
  if (result.status === 0) fail("branch_exists");
  if (result.status !== 1) fail("git_state_unavailable");
}

export function createWorktree(
  profilePath,
  taskId,
  session,
  baseSHA,
  { cwd = process.cwd(), readTask = readCanonicalTask, now = Date.now() } = {},
) {
  safeNames(taskId, session, baseSHA);
  const { profile, root } = loadPrimary(profilePath, cwd);
  const { treeRoot, metadataRoot } = assertManagedDirectories(profile, root);
  mkdirSync(metadataRoot, { recursive: true });
  return withProvisionLock(metadataRoot, () => {
    const claim = validateClaim(
      readTask(String(taskId), profile.boardDir),
      taskId,
      session,
      now,
    );
    const base = verifyBase(root, baseSHA);
    const suffix = `${taskId}-${session}`;
    const branch = `workflow/${suffix}`;
    const worktreePath = join(treeRoot, suffix);
    const manifestPath = join(metadataRoot, "workers", `${suffix}.json`);
    const childArtifactsRoot = resolveProfilePaths({
      ...profile,
      repositoryRoot: worktreePath,
    }).artifactsRoot;
    const childProfilePath = join(childArtifactsRoot, PROFILE_NAME);
    assertPathAncestorsStayInside(root, join(worktreePath, "placeholder"));
    assertPathAncestorsStayInside(
      root,
      join(metadataRoot, "workers", "placeholder"),
    );
    if (existsIncludingSymlink(worktreePath)) fail("worktree_path_exists");
    if (existsIncludingSymlink(manifestPath)) fail("manifest_exists");
    assertNoBranch(root, branch);

    try {
      mkdirSync(treeRoot, { recursive: true });
      run("git", ["worktree", "add", "-b", branch, worktreePath, base], root, {
        code: "worktree_create_failed",
        timeout: 30000,
      });
    } catch (error) {
      if (error instanceof WorktreeError) throw error;
      fail("worktree_create_failed");
    }

    const childProfile = { ...profile, repositoryRoot: worktreePath };
    const manifest = {
      version: 1,
      projectId: profile.projectId,
      primaryRepositoryRoot: root,
      taskId: String(taskId),
      session,
      branch,
      path: worktreePath,
      baseSHA: base,
      profilePath: childProfilePath,
      claim,
      createdAt: new Date(now).toISOString(),
    };
    try {
      ensureIgnored(worktreePath, `${profile.paths.artifactsDir}/`);
      const childConfig = childArtifactsRoot;
      mkdirSync(childConfig, { recursive: true, mode: 0o700 });
      writeExclusive(
        childProfilePath,
        `${JSON.stringify(childProfile, null, 2)}\n`,
      );
      const workersDir = dirname(manifestPath);
      mkdirSync(workersDir, { recursive: true, mode: 0o700 });
      writeExclusive(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    } catch (error) {
      fail("post_create_write_failed", {
        path: worktreePath,
        branch,
        profilePath: childProfilePath,
        manifestPath,
        cause: error instanceof WorktreeError ? error.code : "write_failed",
        recoverable: true,
      });
    }
    return inspectRecord(profile, root, manifestPath, manifest);
  });
}

function readManifest(path) {
  try {
    if (lstatSync(path).isSymbolicLink()) fail("manifest_invalid");
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(value) || value.version !== 1) fail("manifest_invalid");
    return value;
  } catch (error) {
    if (error instanceof WorktreeError) throw error;
    fail("manifest_invalid");
  }
}

function gitAt(path, args, code) {
  return run("git", args, path, { code });
}

function validateManifestSchema(manifest) {
  const claimFields = ["id", "status", "claimedBy", "claimedAt"];
  const claim = manifest?.claim;
  if (
    !isObject(manifest) ||
    Object.keys(manifest).length !== MANIFEST_FIELDS.length ||
    MANIFEST_FIELDS.some((field) => !Object.hasOwn(manifest, field)) ||
    manifest.version !== 1 ||
    typeof manifest.projectId !== "string" ||
    manifest.projectId.length === 0 ||
    typeof manifest.primaryRepositoryRoot !== "string" ||
    !isAbsolute(manifest.primaryRepositoryRoot) ||
    typeof manifest.taskId !== "string" ||
    typeof manifest.session !== "string" ||
    typeof manifest.branch !== "string" ||
    typeof manifest.path !== "string" ||
    !isAbsolute(manifest.path) ||
    typeof manifest.baseSHA !== "string" ||
    !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(manifest.baseSHA) ||
    typeof manifest.profilePath !== "string" ||
    !isAbsolute(manifest.profilePath) ||
    !isObject(claim) ||
    Object.keys(claim).length !== claimFields.length ||
    claimFields.some((field) => !Object.hasOwn(claim, field)) ||
    typeof claim.id !== "string" ||
    typeof claim.status !== "string" ||
    typeof claim.claimedBy !== "string" ||
    typeof claim.claimedAt !== "string" ||
    !Number.isFinite(Date.parse(claim.claimedAt)) ||
    typeof manifest.createdAt !== "string" ||
    !Number.isFinite(Date.parse(manifest.createdAt))
  )
    fail("manifest_invalid");
  if (
    !TASK_ID_PATTERN.test(manifest.taskId) ||
    !SESSION_PATTERN.test(manifest.session)
  )
    fail("manifest_invalid");
}

function validateManifest(profile, root, manifestPath, manifest) {
  validateManifestSchema(manifest);
  const { taskId, session } = manifest;
  const suffix = `${taskId}-${session}`;
  const worktreePath = join(root, ".worktrees", "sol-luna", suffix);
  const artifactsRoot = resolveProfilePaths({
    ...profile,
    repositoryRoot: root,
  }).artifactsRoot;
  const expectedManifestPath = join(artifactsRoot, "workers", `${suffix}.json`);
  if (
    manifest.projectId !== profile.projectId ||
    manifest.primaryRepositoryRoot !== root ||
    manifest.branch !== `workflow/${suffix}` ||
    manifest.path !== worktreePath ||
    manifestPath !== expectedManifestPath ||
    manifest.profilePath !==
      join(
        resolveProfilePaths({ ...profile, repositoryRoot: worktreePath })
          .artifactsRoot,
        PROFILE_NAME,
      ) ||
    manifest.claim.id !== taskId ||
    manifest.claim.status !== "in-progress" ||
    manifest.claim.claimedBy !== session
  )
    fail("manifest_scope_mismatch");
  return { taskId, session, suffix, worktreePath };
}

function worktreeRecord(manifest, worktreePath, status, head, dirty, error) {
  return {
    taskId: manifest.taskId,
    session: manifest.session,
    projectId: manifest.projectId,
    branch: manifest.branch,
    path: worktreePath,
    baseSHA: manifest.baseSHA,
    profilePath: manifest.profilePath,
    status,
    head,
    dirty,
    ...(error ? { error } : {}),
  };
}

function inspectRecord(profile, root, manifestPath, manifest) {
  const { worktreePath } = validateManifest(
    profile,
    root,
    manifestPath,
    manifest,
  );
  assertPathAncestorsStayInside(root, worktreePath);
  let pathStat;
  try {
    pathStat = lstatSync(worktreePath);
  } catch (error) {
    if (error?.code === "ENOENT")
      return worktreeRecord(
        manifest,
        worktreePath,
        "removed",
        null,
        null,
        "managed_worktree_missing",
      );
    fail("managed_worktree_unavailable");
  }
  if (pathStat.isSymbolicLink()) fail("managed_worktree_outside_root");
  const resolvedWorktreePath = realpathOrFail(
    worktreePath,
    "managed_worktree_unavailable",
  );
  if (
    resolve(worktreePath) !== resolvedWorktreePath ||
    !inside(join(root, ".worktrees", "sol-luna"), resolvedWorktreePath)
  )
    fail("managed_worktree_outside_root");
  const profilePath = join(
    resolveProfilePaths({ ...profile, repositoryRoot: resolvedWorktreePath })
      .artifactsRoot,
    PROFILE_NAME,
  );
  assertPathAncestorsStayInside(worktreePath, profilePath);
  try {
    if (lstatSync(profilePath).isSymbolicLink())
      fail("child_profile_scope_mismatch");
  } catch (error) {
    if (error instanceof WorktreeError) throw error;
    fail("child_profile_scope_mismatch");
  }
  const childProfile = readProfile(profilePath);
  if (
    childProfile.projectId !== profile.projectId ||
    childProfile.boardDir !== profile.boardDir ||
    childProfile.paths.artifactsDir !== profile.paths.artifactsDir ||
    childProfile.paths.boardLockFile !== profile.paths.boardLockFile ||
    childProfile.repositoryRoot !== worktreePath
  )
    fail("child_profile_scope_mismatch");
  const top = realpathOrFail(
    gitAt(
      worktreePath,
      ["rev-parse", "--show-toplevel"],
      "worktree_git_invalid",
    ),
  );
  const primaryCommonValue = gitAt(
    root,
    ["rev-parse", "--git-common-dir"],
    "primary_git_invalid",
  );
  const primaryCommon = realpathOrFail(
    isAbsolute(primaryCommonValue)
      ? primaryCommonValue
      : resolve(root, primaryCommonValue),
  );
  const worktreeCommonValue = gitAt(
    worktreePath,
    ["rev-parse", "--git-common-dir"],
    "worktree_git_invalid",
  );
  const worktreeCommon = realpathOrFail(
    isAbsolute(worktreeCommonValue)
      ? worktreeCommonValue
      : resolve(worktreePath, worktreeCommonValue),
  );
  if (top !== worktreePath || primaryCommon !== worktreeCommon)
    fail("worktree_git_scope_mismatch");
  const branch = gitAt(
    worktreePath,
    ["branch", "--show-current"],
    "worktree_git_invalid",
  );
  if (branch !== manifest.branch) fail("worktree_branch_mismatch");
  const head = gitAt(
    worktreePath,
    ["rev-parse", "HEAD"],
    "worktree_git_invalid",
  );
  const status = gitAt(
    worktreePath,
    ["status", "--porcelain", "--untracked-files=all"],
    "worktree_git_invalid",
  );
  return worktreeRecord(
    manifest,
    resolvedWorktreePath,
    "present",
    head,
    status.length > 0,
  );
}

export function listWorktrees(profilePath, { cwd = process.cwd() } = {}) {
  const { profile, root } = loadPrimary(profilePath, cwd);
  const workersDir = join(
    resolveProfilePaths({ ...profile, repositoryRoot: root }).artifactsRoot,
    "workers",
  );
  if (!existsSync(workersDir)) return [];
  if (!inside(root, realpathOrFail(workersDir))) fail("unsafe_path");
  return readdirSync(workersDir)
    .filter((name) => MANIFEST_FILENAME_PATTERN.test(name))
    .sort()
    .map((name) => {
      const manifestPath = join(workersDir, name);
      try {
        return inspectRecord(
          profile,
          root,
          manifestPath,
          readManifest(manifestPath),
        );
      } catch (error) {
        return {
          manifestPath,
          status: "invalid",
          error:
            error instanceof WorktreeError || error instanceof WorkflowError
              ? error.code
              : "worktree_inspection_failed",
        };
      }
    });
}

export function inspectWorktree(
  profilePath,
  managedPath,
  { cwd = process.cwd() } = {},
) {
  const { profile, root } = loadPrimary(profilePath, cwd);
  if (typeof managedPath !== "string" || !isAbsolute(managedPath))
    fail("managed_worktree_outside_root");
  const suppliedPath = resolve(managedPath);
  const treeRoot = join(root, ".worktrees", "sol-luna");
  const suffix = relative(treeRoot, suppliedPath);
  if (!inside(treeRoot, suppliedPath)) fail("managed_worktree_outside_root");
  if (!MANIFEST_FILENAME_PATTERN.test(`${suffix}.json`))
    fail("managed_worktree_unregistered");
  const workersDir = join(
    resolveProfilePaths({ ...profile, repositoryRoot: root }).artifactsRoot,
    "workers",
  );
  if (!existsSync(workersDir) || !inside(root, realpathOrFail(workersDir)))
    fail("managed_worktree_unregistered");
  const manifestPath = join(workersDir, `${suffix}.json`);
  if (!existsSync(manifestPath)) fail("managed_worktree_unregistered");
  return inspectRecord(profile, root, manifestPath, readManifest(manifestPath));
}

function cli(argv) {
  const [command, ...args] = argv;
  if (command === "create" && args.length === 4) {
    const [profilePath, taskId, session, baseSHA] = args;
    return createWorktree(profilePath, taskId, session, baseSHA);
  }
  if (command === "list" && args.length === 1) return listWorktrees(args[0]);
  if (command === "inspect" && args.length === 2)
    return inspectWorktree(args[0], args[1]);
  fail("usage");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    process.stdout.write(
      `${JSON.stringify(cli(process.argv.slice(2)), null, 2)}\n`,
    );
  } catch (error) {
    const code =
      error instanceof WorktreeError || error instanceof WorkflowError
        ? error.code
        : "unexpected_failure";
    const details = error instanceof WorktreeError ? error.details : undefined;
    process.stderr.write(
      `${JSON.stringify({ error: code, ...(Object.keys(details ?? {}).length ? { details } : {}) })}\n`,
    );
    process.exitCode = 1;
  }
}
