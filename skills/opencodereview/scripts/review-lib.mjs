import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  lstatSync,
  realpathSync,
} from "node:fs";
import { join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_REVIEW_BUDGET = 5_000_000;

export const repositoryRoot = () =>
  git(process.cwd(), ["rev-parse", "--show-toplevel"]);
const DEFAULT_ARTIFACT_DIRECTORY = ".ocr-review";
const artifactNames = new Map();
export function useArtifactDirectory(root, name) {
  if (![DEFAULT_ARTIFACT_DIRECTORY, ".lantern-dev"].includes(name))
    throw new Error("Unsupported review artifact directory");
  artifactNames.set(resolve(root), name);
}
export function artifactBase(root) {
  return join(
    root,
    artifactNames.get(resolve(root)) ?? DEFAULT_ARTIFACT_DIRECTORY,
  );
}
export function errorMessage(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Unknown failure (non-Error rejection)";
}
export const git = (root, args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  }).trimEnd();
export function resolveRange(root, from, to = "HEAD") {
  const head = git(root, ["rev-parse", "--verify", `${to}^{commit}`]);
  const base = git(root, [
    "merge-base",
    git(root, ["rev-parse", "--verify", `${from}^{commit}`]),
    head,
  ]);
  return { base, head };
}
export function fingerprint(root) {
  const hash = createHash("sha256");
  const files = git(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ])
    .split("\0")
    .filter(Boolean);
  for (const path of [...new Set(files)].sort()) {
    hash.update(path).update("\0");
    try {
      const stat = lstatSync(join(root, path));
      if (stat.isFile()) hash.update(readFileSync(join(root, path)));
      else if (stat.isSymbolicLink())
        throw new Error(`Refuse symbolic source input: ${path}`);
      else hash.update(git(root, ["ls-files", "--stage", "--", path]));
    } catch (error) {
      if (error.code === "ENOENT") hash.update("deleted");
      else throw error;
    }
    hash.update("\0");
  }
  hash.update(process.version).update(process.platform).update(process.arch);
  return hash.digest("hex");
}
export function checkoutChanged(root, expectedFingerprint, expectedHead) {
  return (
    fingerprint(root) !== expectedFingerprint ||
    git(root, ["rev-parse", "HEAD"]) !== expectedHead
  );
}
export function artifactDirectory(root, kind) {
  const directory = join(artifactBase(root), `${kind}-${randomUUID()}`);
  try {
    git(root, ["check-ignore", "--quiet", "--", relative(root, directory)]);
  } catch (error) {
    if (error.status === 1)
      throw new Error(
        "Review artifact directory must be Git-ignored before review",
        { cause: error },
      );
    throw error;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}
export function writeReport(path, report) {
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
}
export async function runPhase(
  name,
  command,
  args,
  { root, directory, env = process.env } = {},
) {
  if (!root || !directory)
    throw new Error("Phase root and artifact directory are required");
  const started = performance.now();
  const log = join(directory, `${name}.log`);
  const descriptor = openSync(log, "wx", 0o600);
  try {
    const exitCode = await new Promise((accept, reject) => {
      const child = spawn(command, args, {
        cwd: root,
        env,
        stdio: ["ignore", descriptor, descriptor],
      });
      child.once("error", reject);
      child.once("exit", (code) => accept(code ?? 1));
    });
    return {
      name,
      elapsedMs: Math.round(performance.now() - started),
      exitCode,
      log,
    };
  } finally {
    closeSync(descriptor);
  }
}
export function isMain(url) {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(fileURLToPath(url)) ===
      realpathSync(resolve(process.argv[1]))
    );
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
export function fail(error) {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
}
