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
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

export const DEFAULT_REVIEW_BUDGET = 5_000_000;
const CLEANUP_GRACE_MS = 1_000;
const PROCESS_GROUP_POLL_INTERVAL_MS = 25;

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
function phaseExitCode(timedOut, cancelledBy, childExitCode) {
  if (timedOut) return 124;
  if (cancelledBy === "SIGINT") return 130;
  if (cancelledBy === "SIGTERM") return 143;
  return childExitCode ?? 1;
}
export async function runPhase(
  name,
  command,
  args,
  {
    root,
    directory,
    env = process.env,
    timeoutMs,
    onSpawn,
    onCleanupConfirmed,
    signalProcessTree = (child, signal) => {
      if (process.platform !== "win32" && child.pid)
        process.kill(-child.pid, signal);
      else child.kill(signal);
    },
  } = {},
) {
  if (!root || !directory)
    throw new Error("Phase root and artifact directory are required");
  const started = performance.now();
  const log = join(directory, `${name}.log`);
  const descriptor = openSync(log, "wx", 0o600);
  let timedOut = false;
  let cancelledBy;
  try {
    const exitCode = await new Promise((accept, reject) => {
      const bounded = Number.isFinite(timeoutMs) && timeoutMs > 0;
      const lifecycleObserved =
        typeof onSpawn === "function" &&
        typeof onCleanupConfirmed === "function";
      if ((onSpawn || onCleanupConfirmed) && !lifecycleObserved) {
        reject(
          new Error("Review lifecycle observers must be supplied as a pair"),
        );
        return;
      }
      if (lifecycleObserved && (!bounded || process.platform === "win32")) {
        reject(
          new Error(
            "Observed native reviews require a bounded POSIX process group",
          ),
        );
        return;
      }
      const child = spawn(command, args, {
        cwd: root,
        env,
        stdio: ["ignore", descriptor, descriptor],
        detached: bounded && process.platform !== "win32",
      });
      const ownedProcessGroupId =
        bounded && process.platform !== "win32" ? child.pid : undefined;
      let settled = false;
      let childExited = false;
      let forcedSignalAttemptSucceeded = false;
      let cleanupGraceExpired = false;
      let cleanupGraceStarted = false;
      let processGroupAbsent = false;
      let lifecycleObserverError;
      let cleanupObserverCalled = false;
      let normalExitWithDescendants = false;
      let childExitCode = 1;
      let cleanupError;
      let processGroupProbeError;
      let killTimer, deadline, cleanupGraceTimer, processGroupProbeTimer;
      const probeOwnedProcessGroup = () => {
        if (ownedProcessGroupId === undefined) {
          processGroupProbeError ??= new Error(
            "POSIX owned process-group absence probe is unsupported",
          );
          processGroupAbsent = false;
          return;
        }
        try {
          process.kill(-ownedProcessGroupId, 0);
          processGroupAbsent = false;
        } catch (error) {
          if (error.code === "ESRCH") {
            processGroupAbsent = true;
            return;
          }
          processGroupAbsent = false;
          processGroupProbeError ??= error;
        }
      };
      const pollOwnedProcessGroup = () => {
        if (settled || cleanupGraceExpired) return;
        probeOwnedProcessGroup();
        settleExit();
        if (!settled && !cleanupGraceExpired)
          processGroupProbeTimer = setTimeout(
            pollOwnedProcessGroup,
            PROCESS_GROUP_POLL_INTERVAL_MS,
          );
      };
      const startCleanupGrace = () => {
        if (cleanupGraceStarted) return;
        cleanupGraceStarted = true;
        cleanupGraceTimer = setTimeout(() => {
          cleanupGraceExpired = true;
          probeOwnedProcessGroup();
          settleExit();
        }, CLEANUP_GRACE_MS);
        pollOwnedProcessGroup();
      };
      const confirmCleanup = () => {
        if (!lifecycleObserved || cleanupObserverCalled) return;
        cleanupObserverCalled = true;
        try {
          onCleanupConfirmed({ processGroupId: ownedProcessGroupId });
        } catch (error) {
          lifecycleObserverError ??= error;
        }
      };
      const settleExit = () => {
        if (settled) return;
        const cleanupStarted =
          timedOut ||
          Boolean(cancelledBy) ||
          normalExitWithDescendants ||
          Boolean(lifecycleObserverError);
        const observerFailureAfterCleanup =
          Boolean(lifecycleObserverError) && childExited && processGroupAbsent;
        const cleanupConfirmed =
          cleanupStarted &&
          childExited &&
          processGroupAbsent &&
          (forcedSignalAttemptSucceeded || observerFailureAfterCleanup);
        const normalExitConfirmed =
          lifecycleObserved &&
          childExited &&
          !cleanupStarted &&
          processGroupAbsent;
        if (!cleanupStarted && !childExited) return;
        if (normalExitConfirmed) confirmCleanup();
        if (
          cleanupStarted &&
          !cleanupConfirmed &&
          !cleanupGraceExpired &&
          !observerFailureAfterCleanup
        )
          return;
        settled = true;
        clearTimeout(deadline);
        clearTimeout(killTimer);
        clearTimeout(cleanupGraceTimer);
        clearTimeout(processGroupProbeTimer);
        process.removeListener("SIGINT", onInterrupt);
        process.removeListener("SIGTERM", onTerminate);
        if (
          cleanupError ||
          processGroupProbeError ||
          (cleanupStarted && !cleanupConfirmed)
        ) {
          const processTreeState =
            childExited && processGroupAbsent
              ? `owned process group ${ownedProcessGroupId} was confirmed absent after child exit`
              : `child/process-tree lifetime is unknown (owned process group ${ownedProcessGroupId ?? "unsupported"})`;
          let reason;
          if (cleanupError) {
            reason = `signal failure: ${errorMessage(cleanupError)}`;
          } else if (processGroupProbeError) {
            reason = `process-group probe failed: ${errorMessage(processGroupProbeError)}`;
          } else if (lifecycleObserverError) {
            reason = `lifecycle observer failed: ${errorMessage(lifecycleObserverError)}`;
          } else if (!childExited) {
            reason =
              "no direct-child exit was observed before the cleanup grace expired";
          } else if (!forcedSignalAttemptSucceeded) {
            reason =
              "forced process-tree signal was not confirmed before the cleanup grace expired";
          } else if (!processGroupAbsent) {
            reason =
              "owned process group remained present through the cleanup grace";
          } else {
            reason =
              "process-tree cleanup did not complete within the cleanup grace";
          }
          const failure = new Error(
            `Review process-tree cleanup is uncertain: ${reason}; ${processTreeState}; allowance reservation remains pending`,
            (cleanupError ?? processGroupProbeError)
              ? { cause: cleanupError ?? processGroupProbeError }
              : undefined,
          );
          if (!childExited) child.unref();
          reject(failure);
          return;
        }
        if (cleanupStarted && cleanupConfirmed) confirmCleanup();
        if (lifecycleObserverError) {
          const observerProcessState =
            childExited && processGroupAbsent
              ? `; owned process group ${ownedProcessGroupId} was confirmed absent after child exit`
              : `; child/process-tree lifetime is unknown (owned process group ${ownedProcessGroupId ?? "unsupported"})`;
          reject(
            new Error(
              `Review process lifecycle could not be recorded: ${errorMessage(lifecycleObserverError)}${observerProcessState}`,
              { cause: lifecycleObserverError },
            ),
          );
          return;
        }
        if (normalExitWithDescendants) {
          reject(
            new Error(
              "Review process exited while owned descendants remained; descendants were stopped and the review result is not accepted",
            ),
          );
          return;
        }
        accept(phaseExitCode(timedOut, cancelledBy, childExitCode));
      };
      const stopTree = (signal) => {
        try {
          signalProcessTree(child, signal);
          return true;
        } catch (error) {
          if (error.code === "ESRCH") return true;
          cleanupError ??= error;
          return false;
        }
      };
      const forceCleanup = () => {
        clearTimeout(killTimer);
        forcedSignalAttemptSucceeded = stopTree("SIGKILL");
        settleExit();
      };
      const scheduleKill = () => {
        killTimer = setTimeout(() => {
          forceCleanup();
        }, 250);
      };
      const onInterrupt = () => {
        if (cancelledBy) {
          forceCleanup();
          return;
        }
        cancelledBy = "SIGINT";
        clearTimeout(deadline);
        startCleanupGrace();
        stopTree("SIGINT");
        scheduleKill();
      };
      const onTerminate = () => {
        if (cancelledBy) {
          forceCleanup();
          return;
        }
        cancelledBy = "SIGTERM";
        clearTimeout(deadline);
        startCleanupGrace();
        stopTree("SIGTERM");
        scheduleKill();
      };
      if (bounded) {
        process.on("SIGINT", onInterrupt);
        process.on("SIGTERM", onTerminate);
      }
      deadline = bounded
        ? setTimeout(() => {
            timedOut = true;
            startCleanupGrace();
            stopTree("SIGTERM");
            scheduleKill();
          }, timeoutMs)
        : undefined;
      const done = (code) => {
        if (settled) return;
        childExited = true;
        childExitCode = code ?? 1;
        clearTimeout(deadline);
        if (lifecycleObserved && !timedOut && !cancelledBy) {
          probeOwnedProcessGroup();
          if (processGroupAbsent) {
            confirmCleanup();
          } else {
            normalExitWithDescendants = true;
            startCleanupGrace();
            stopTree("SIGTERM");
            scheduleKill();
          }
        }
        settleExit();
      };
      child.once("spawn", () => {
        if (!lifecycleObserved) return;
        try {
          onSpawn({ pid: child.pid, processGroupId: ownedProcessGroupId });
        } catch (error) {
          lifecycleObserverError ??= error;
          startCleanupGrace();
          stopTree("SIGTERM");
          scheduleKill();
        }
      });
      child.once("error", (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(deadline);
          clearTimeout(killTimer);
          clearTimeout(cleanupGraceTimer);
          clearTimeout(processGroupProbeTimer);
          process.removeListener("SIGINT", onInterrupt);
          process.removeListener("SIGTERM", onTerminate);
          reject(error);
        }
      });
      child.once("exit", (code) => done(code));
    });
    return {
      name,
      elapsedMs: Math.round(performance.now() - started),
      exitCode: phaseExitCode(timedOut, cancelledBy, exitCode),
      timedOut,
      cancelled: Boolean(cancelledBy),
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
