import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  openSync,
  closeSync,
  lstatSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

export const ocrConfigurationPath = (home = homedir()) =>
  join(home, ".opencodereview/config.json");

export const repositoryRoot = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
);
export const graphProject = "Users-roman-projects-lantern";
export const developmentScriptPatterns = [
  "scripts/development-*.mjs",
  "scripts/dev-check.mjs",
  "scripts/review-slice.mjs",
  "scripts/opencodereview-skill.mjs",
  "skills/opencodereview/scripts/*.mjs",
  "skills/opencodereview/tests/*.mjs",
  "skills/sol-luna-workflow/scripts/*.mjs",
  "skills/sol-luna-workflow/tests/*.mjs",
  "scripts/slice-context.mjs",
  "scripts/measure-phase.mjs",
  "scripts/benchmark-vitest.mjs",
  "scripts/configure-development-tools.mjs",
  "scripts/install-ocr-mcp-tools.mjs",
  "scripts/check-ocr-mcp-tools.mjs",
  "scripts/review-mcp-server.mjs",
];
export function isDevelopmentScript(path) {
  return developmentScriptPatterns.some((pattern) => {
    const [prefix, suffix] = pattern.split("*");
    return suffix === undefined
      ? path === prefix
      : path.startsWith(prefix) &&
          path.endsWith(suffix) &&
          !path.slice(prefix.length).includes("/");
  });
}
export const graphReadTools = [
  "index_status",
  "search_graph",
  "trace_path",
  "get_code_snippet",
  "get_file_outline",
  "check_index_coverage",
];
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
export function changedFiles(root, range) {
  return [
    ...new Set(
      [
        git(root, ["diff", "--name-only", "-z", range.base, range.head]),
        git(root, ["diff", "HEAD", "--name-only", "-z"]),
        git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
      ].flatMap((value) => value.split("\0").filter(Boolean)),
    ),
  ].sort();
}
export function artifactDirectory(root, kind) {
  const directory = join(root, ".lantern-dev", `${kind}-${randomUUID()}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}
export function writeReport(path, report) {
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
}
/**
 * @param {string} name
 * @param {string} command
 * @param {string[]} args
 * @param {{root: string, directory: string, env?: NodeJS.ProcessEnv, signalProcessGroup?: (child: import("node:child_process").ChildProcess, signal: NodeJS.Signals) => void}} options
 */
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
  return process.argv[1] && fileURLToPath(url) === resolve(process.argv[1]);
}
export function fail(error) {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
}
