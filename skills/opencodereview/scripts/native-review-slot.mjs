import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { clearTimeout, setTimeout } from "node:timers";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./review-lib.mjs";

const VERSION = 1;
export const DEFAULT_NATIVE_SLOT_WAIT_MS = 600_000;
const MODULE_PATH = fileURLToPath(import.meta.url);
const PENDING_NAME = "pending.json";
const LOCK_NAME = "native.lock";
const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isCanonicalTimestamp = (value) =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

const identity = (stats) => ({
  device: String(stats.dev),
  inode: String(stats.ino),
});
const mode = (stats) => stats.mode & 0o777;

function fail(message, cause) {
  throw new Error(message, cause ? { cause } : undefined);
}

function lstatIfPresent(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function assertSafeDirectory(path, uid, { privateMode = false } = {}) {
  const stats = lstatSync(path);
  if (stats.isSymbolicLink() || !stats.isDirectory())
    fail("Native OCR slot cache path must contain only real directories");
  if (stats.uid !== uid || (stats.mode & 0o022) !== 0)
    fail("Native OCR slot cache directory has unsafe ownership or permissions");
  if (privateMode && mode(stats) !== 0o700)
    fail("Native OCR slot helper directory must have mode 0700");
  return stats;
}

function assertDirectoryChain(path, uid, home) {
  if (!isAbsolute(path)) fail("Native OCR slot cache path must be absolute");
  const parts = path.split("/").filter(Boolean);
  let current = "/";
  assertSafeDirectory(current, 0);
  for (const part of parts) {
    current = join(current, part);
    const stats = lstatSync(current);
    if (
      stats.isSymbolicLink() ||
      !stats.isDirectory() ||
      (stats.mode & 0o022) !== 0
    )
      fail("Native OCR slot cache path contains an unsafe directory");
    if (
      (current === home || current.startsWith(`${home}/`)) &&
      stats.uid !== uid
    )
      fail("Native OCR slot cache directory has unsafe ownership");
  }
}

function assertPrivateRegularFile(path, uid, { missing = false } = {}) {
  let stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if (missing && error.code === "ENOENT") return null;
    throw error;
  }
  if (
    stats.isSymbolicLink() ||
    !stats.isFile() ||
    stats.uid !== uid ||
    mode(stats) !== 0o600 ||
    stats.nlink !== 1
  )
    fail(
      "Native OCR slot state file has unsafe type, ownership, mode, or links",
    );
  return stats;
}

function fsyncDirectory(directory) {
  const descriptor = openSync(directory, fsConstants.O_RDONLY);
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function writeExclusive(path, contents) {
  const descriptor = openSync(
    path,
    fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_EXCL |
      (fsConstants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    writeSync(descriptor, contents);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function atomicReplace(path, contents, uid) {
  assertPrivateRegularFile(path, uid);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeExclusive(temporary, contents);
    assertPrivateRegularFile(temporary, uid);
    renameSync(temporary, path);
    fsyncDirectory(dirname(path));
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Native OCR slot state update and temporary cleanup failed",
        { cause: cleanupError },
      );
    }
    throw error;
  }
}

function readJson(path, uid) {
  assertPrivateRegularFile(path, uid);
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("Native OCR slot state is malformed");
  return value;
}

function getUser(dependencies) {
  const user = dependencies.user ?? userInfo();
  if (!Number.isSafeInteger(user.uid) || user.uid < 0)
    fail("Native OCR slot cannot resolve the current OS user");
  if (typeof user.homedir !== "string" || !isAbsolute(user.homedir))
    fail("Native OCR slot cannot resolve the current OS user's home directory");
  return user;
}

function resolveExecutable(platform, pathEnv, dependencies) {
  // This injection is a private in-process seam for protocol tests. The CLI
  // never reads a resolver or utility override from its environment.
  if (dependencies.lockExecutableResolver) {
    const executable = dependencies.lockExecutableResolver(platform, pathEnv);
    return executable && isAbsolute(executable) ? executable : null;
  }
  const trustedExecutable = (candidate) => {
    try {
      if (!isAbsolute(candidate)) return null;
      const canonical = realpathSync(candidate);
      const executable = statSync(canonical);
      if (
        !executable.isFile() ||
        executable.uid !== 0 ||
        !(executable.mode & 0o111) ||
        (executable.mode & 0o022) !== 0
      )
        return null;
      for (let parent = dirname(canonical); ; parent = dirname(parent)) {
        const directory = statSync(parent);
        if (
          !directory.isDirectory() ||
          directory.uid !== 0 ||
          (directory.mode & 0o022) !== 0
        )
          return null;
        if (parent === dirname(parent)) break;
      }
      return canonical;
    } catch {
      return null;
    }
  };
  if (platform === "darwin") return trustedExecutable("/usr/bin/lockf");
  if (platform !== "linux") return null;
  for (const directory of pathEnv.split(":")) {
    if (!directory || !isAbsolute(directory)) continue;
    const candidate = trustedExecutable(join(directory, "flock"));
    if (candidate) return candidate;
  }
  return null;
}

function slotPaths(dependencies = {}) {
  const user = getUser(dependencies);
  const home = resolve(user.homedir);
  const cache = join(home, ".cache");
  const helper = dependencies.directory ?? join(cache, "opencodereview-helper");
  if (resolve(helper) !== helper || !helper.startsWith(`${cache}/`))
    fail(
      "Native OCR slot test directory must remain inside the current user's cache",
    );
  return {
    user,
    home,
    cache,
    helper,
    lock: join(helper, LOCK_NAME),
    pending: join(helper, PENDING_NAME),
  };
}

function ensurePaths(paths) {
  assertDirectoryChain(paths.home, paths.user.uid, paths.home);
  try {
    mkdirSync(paths.cache, { mode: 0o700 });
    fsyncDirectory(paths.home);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  assertDirectoryChain(paths.cache, paths.user.uid, paths.home);
  try {
    mkdirSync(paths.helper, { mode: 0o700 });
    fsyncDirectory(paths.cache);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  assertSafeDirectory(paths.helper, paths.user.uid, { privateMode: true });
  const lockStat = assertPrivateRegularFile(paths.lock, paths.user.uid, {
    missing: true,
  });
  if (!lockStat) {
    try {
      writeExclusive(paths.lock, "");
      fsyncDirectory(paths.helper);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  const stableStat = assertPrivateRegularFile(paths.lock, paths.user.uid);
  return identity(stableStat);
}

function utilityArgs(platform, lockPath, timeoutSeconds, command, args) {
  if (platform === "darwin")
    return ["-k", "-t", String(timeoutSeconds), lockPath, command, ...args];
  return ["-w", String(timeoutSeconds), lockPath, command, ...args];
}

function parseHandshake(line, nonce, expected) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    fail("Native OCR slot holder returned an invalid readiness handshake");
  }
  if (
    value?.type !== "ready" ||
    value.version !== VERSION ||
    !CANONICAL_UUID.test(value.nonce) ||
    !CANONICAL_UUID.test(nonce) ||
    value.nonce !== nonce ||
    value.device !== expected.device ||
    value.inode !== expected.inode
  )
    fail(
      "Native OCR slot holder readiness did not match the expected lock inode",
    );
}

async function awaitHolder(child, { timeoutMs, signal }) {
  return new Promise((resolvePromise, rejectPromise) => {
    let stdout = "";
    let settled = false;
    let ready = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      child.removeListener("error", onError);
      child.removeListener("exit", onExit);
      child.stdout?.removeListener("data", onData);
      if (error) rejectPromise(error);
      else resolvePromise();
    };
    const onData = (chunk) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 4096)
        return finish(
          new Error("Native OCR slot holder handshake exceeded its bound"),
        );
      const newline = stdout.indexOf("\n");
      if (newline < 0) return;
      try {
        parseHandshake(
          stdout.slice(0, newline),
          child.__slotNonce,
          child.__slotIdentity,
        );
        child.__slotReadyCallback?.();
        ready = true;
        finish();
      } catch (error) {
        finish(error);
      }
    };
    const onError = (error) => finish(error);
    const onExit = (code, exitSignal) => {
      if (!ready)
        finish(
          new Error(
            `Native OCR slot lock utility exited before readiness (code ${code}, signal ${exitSignal ?? "none"})`,
          ),
        );
    };
    const onAbort = () =>
      finish(signal.reason ?? new Error("Native OCR slot wait cancelled"));
    const timer = setTimeout(
      () => finish(new Error("Native OCR slot wait timed out")),
      timeoutMs,
    );
    child.once("error", onError);
    child.once("exit", onExit);
    child.stdout?.on("data", onData);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function holderMode(args) {
  if (
    args.length !== 6 ||
    args[0] !== "--holder" ||
    !/^\d+$/.test(args[2]) ||
    !/^\d+$/.test(args[3]) ||
    !/^\d+$/.test(args[4])
  )
    fail("Invalid internal native OCR slot holder invocation");
  const [, lockPath, device, inode, uidText, nonce] = args;
  if (!isAbsolute(lockPath) || !CANONICAL_UUID.test(nonce))
    fail("Invalid internal native OCR slot holder invocation");
  const uid = Number(uidText);
  if (!Number.isSafeInteger(uid) || uid !== process.getuid?.())
    fail("Native OCR slot holder OS user mismatch");
  assertPrivateRegularFile(lockPath, uid);
  const stats = statSync(lockPath);
  if (String(stats.dev) !== device || String(stats.ino) !== inode)
    fail("Native OCR slot holder observed a different lock inode");
  process.stdout.write(
    `${JSON.stringify({ type: "ready", version: VERSION, nonce, device, inode })}\n`,
  );
  process.stdin.resume();
  process.stdin.once("end", () => process.exit(0));
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode) return Promise.resolve(true);
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolvePromise(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", onExit);
    if (child.exitCode !== null || child.signalCode) finish(true);
  });
}

function signalHolder(child, signal) {
  if (!child.pid) fail("Native OCR slot holder has no process identity");
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function assertHolderProcessGroup(child, message) {
  if (!child.pid) fail(message);
  try {
    process.kill(-child.pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") fail(message);
    fail(`${message}; holder liveness is unknown`, error);
  }
}

async function stopHolder(child) {
  child.stdin?.destroy();
  if (await waitForExit(child, 0)) return;
  signalHolder(child, "SIGTERM");
  if (await waitForExit(child, 250)) return;
  signalHolder(child, "SIGKILL");
  if (!(await waitForExit(child, 2_000)))
    fail("Native OCR slot holder did not exit after bounded TERM/KILL cleanup");
}

async function closeHolder(child) {
  if (child.exitCode !== null || child.signalCode) return;
  child.stdin.end();
  if (await waitForExit(child, 2_000)) return;
  await stopHolder(child);
}

async function startHolder(paths, lockIdentity, dependencies, signal) {
  const platform = dependencies.platform ?? process.platform;
  const lockExecutable = resolveExecutable(
    platform,
    dependencies.pathEnv ?? process.env.PATH ?? "",
    dependencies,
  );
  if (!lockExecutable)
    fail("Native OCR slot requires lockf on macOS or flock on Linux");
  const timeoutMs = dependencies.waitTimeoutMs ?? DEFAULT_NATIVE_SLOT_WAIT_MS;
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > DEFAULT_NATIVE_SLOT_WAIT_MS
  )
    fail("Native OCR slot wait timeout is outside its supported bound");
  const timeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  const nonce = randomUUID();
  const args = utilityArgs(
    platform,
    paths.lock,
    timeoutSeconds,
    process.execPath,
    [
      MODULE_PATH,
      "--holder",
      paths.lock,
      lockIdentity.device,
      lockIdentity.inode,
      String(paths.user.uid),
      nonce,
    ],
  );
  const child = spawn(lockExecutable, args, {
    cwd: paths.home,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: platform !== "win32",
  });
  child.stderr?.resume();
  child.__slotNonce = nonce;
  child.__slotIdentity = lockIdentity;
  child.__slotReadyCallback = dependencies.onHolderReadyForTests
    ? () => dependencies.onHolderReadyForTests(dependencies.abortWaitForTests)
    : undefined;
  try {
    dependencies.onHolderSpawnForTests?.(child.pid);
    await awaitHolder(child, { timeoutMs, signal });
    const current = assertPrivateRegularFile(paths.lock, paths.user.uid);
    const actual = identity(current);
    if (
      actual.device !== lockIdentity.device ||
      actual.inode !== lockIdentity.inode
    )
      fail("Native OCR slot lock inode changed while acquiring the slot");
  } catch (error) {
    try {
      await stopHolder(child);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Native OCR slot acquisition failed and its holder could not be stopped safely",
        { cause: cleanupError },
      );
    }
    throw error;
  }
  return child;
}

function syncState(paths, uid, state, fileOperations) {
  const contents = `${JSON.stringify(state, null, 2)}\n`;
  if (assertPrivateRegularFile(paths.pending, uid, { missing: true })) {
    const current = validatePendingState(paths, readJson(paths.pending, uid));
    if (!stateIsOwned(current, state.invocationId, state.ownerPid))
      fail("Native OCR pending marker ownership changed; retaining it");
    atomicReplace(paths.pending, contents, uid);
  } else {
    writeExclusive(paths.pending, contents);
    (fileOperations?.fsyncDirectory ?? fsyncDirectory)(paths.helper);
  }
}

function createPending(
  paths,
  uid,
  ownerPid,
  queuedAt,
  acquiredAt,
  lockIdentity,
) {
  if (assertPrivateRegularFile(paths.pending, uid, { missing: true }))
    fail(
      "A previous native OCR invocation is unresolved; inspect status and recover explicitly",
    );
  const state = {
    version: VERSION,
    invocationId: randomUUID(),
    ownerPid,
    lock: lockIdentity,
    queuedAt,
    acquiredAt,
    state: "no_native_started",
    nativePid: null,
    processGroupId: null,
    nativeStartedAt: null,
    cleanupConfirmedAt: null,
  };
  return state;
}

function stateIsOwned(state, invocationId, ownerPid) {
  return (
    state.version === VERSION &&
    state.invocationId === invocationId &&
    state.ownerPid === ownerPid
  );
}

function removeOwnedPending(paths, uid, invocationId, ownerPid) {
  const stats = assertPrivateRegularFile(paths.pending, uid);
  const state = validatePendingState(paths, readJson(paths.pending, uid));
  if (!stateIsOwned(state, invocationId, ownerPid))
    fail("Native OCR pending marker ownership changed; retaining it");
  const current = assertPrivateRegularFile(paths.pending, uid);
  if (current.dev !== stats.dev || current.ino !== stats.ino)
    fail("Native OCR pending marker changed during cleanup; retaining it");
  rmSync(paths.pending);
  fsyncDirectory(paths.helper);
}

const isoNow = (now) => new Date(now()).toISOString();

function initializeReportSlot(report, queuedAt) {
  if (report && typeof report === "object")
    report.nativeSlot = {
      status: "queued",
      queuedAt,
      acquiredAt: null,
      nativeStartedAt: null,
      nativeFinishedAt: null,
      finishedAt: null,
      queueWaitMs: null,
      executionMs: null,
      slotHeldMs: null,
    };
}

export async function withNativeReviewSlot(options, dependencies = {}) {
  if (!options || typeof options.run !== "function")
    fail("Native OCR slot requires a dispatch callback");
  const now = dependencies.now ?? Date.now;
  const monotonicNow = dependencies.monotonicNow ?? (() => performance.now());
  const waitTimeoutMs =
    dependencies.waitTimeoutMs ?? DEFAULT_NATIVE_SLOT_WAIT_MS;
  const paths = slotPaths(dependencies);
  const queuedAt = isoNow(now);
  const queuedTick = monotonicNow();
  initializeReportSlot(options.report, queuedAt);
  let holder;
  let state;
  let acquiredTick;
  let nativeStartedTick;
  let nativeStarted = false;
  let cleanupConfirmed = false;
  let holderLost = false;
  let holderLostDuringNative = false;
  let markerCreated = false;
  let lockIdentity;
  let executionError;
  let completedResult;
  let holderCloseError;
  const assertHolderAndLock = () => {
    if (!holder || holderLost || holder.exitCode !== null || holder.signalCode)
      fail("Native OCR slot holder was lost; pending marker retained");
    assertHolderProcessGroup(
      holder,
      "Native OCR slot holder was lost; pending marker retained",
    );
    const actual = identity(
      assertPrivateRegularFile(paths.lock, paths.user.uid),
    );
    if (
      actual.device !== lockIdentity.device ||
      actual.inode !== lockIdentity.inode
    )
      fail(
        "Native OCR slot lock inode changed while held; pending marker retained",
      );
  };
  const controller = new globalThis.AbortController();
  const onInterrupt = () =>
    controller.abort(new Error("Native OCR slot wait cancelled by SIGINT"));
  const onTerminate = () =>
    controller.abort(new Error("Native OCR slot wait cancelled by SIGTERM"));
  let signalListenersInstalled = false;
  const removeSignalListeners = () => {
    if (!signalListenersInstalled) return;
    signalListenersInstalled = false;
    process.removeListener("SIGINT", onInterrupt);
    process.removeListener("SIGTERM", onTerminate);
  };
  const slotReport = options.report?.nativeSlot;
  try {
    lockIdentity = ensurePaths(paths);
    process.once("SIGINT", onInterrupt);
    process.once("SIGTERM", onTerminate);
    signalListenersInstalled = true;
    holder = await startHolder(
      paths,
      lockIdentity,
      {
        ...dependencies,
        waitTimeoutMs,
        abortWaitForTests: () =>
          controller.abort(
            new Error("Native OCR slot wait cancelled at readiness"),
          ),
      },
      controller.signal,
    );
    if (controller.signal.aborted)
      fail(
        controller.signal.reason?.message ?? "Native OCR slot wait cancelled",
      );
    acquiredTick = monotonicNow();
    if (!Number.isFinite(acquiredTick) || acquiredTick < queuedTick)
      fail("Native OCR slot could not measure monotonic queue wait");
    if (slotReport) {
      slotReport.status = "acquired";
      slotReport.acquiredAt = isoNow(now);
      slotReport.queueWaitMs = Math.round(acquiredTick - queuedTick);
    }
    state = createPending(
      paths,
      paths.user.uid,
      process.pid,
      queuedAt,
      slotReport?.acquiredAt ?? isoNow(now),
      lockIdentity,
    );
    // Record the exact ownership before persistence so a trailing directory
    // fsync failure can safely remove only this fully written no-native marker.
    markerCreated = true;
    syncState(paths, paths.user.uid, state, dependencies.fileOperations);
    const onHolderExit = () => {
      holderLost = true;
      if (nativeStarted && !cleanupConfirmed) holderLostDuringNative = true;
    };
    holder.once("exit", onHolderExit);
    if (holder.exitCode !== null || holder.signalCode) onHolderExit();
    const update = (changes) => {
      assertHolderAndLock();
      state = { ...state, ...changes };
      syncState(paths, paths.user.uid, state);
    };
    assertHolderAndLock();
    if (typeof options.sourceCheck === "function" && !options.sourceCheck())
      fail("Checkout changed while waiting for the native OCR slot");
    update({ state: "native_starting" });
    if (controller.signal.aborted)
      fail(
        controller.signal.reason?.message ??
          "Native OCR slot wait cancelled before dispatch",
      );
    let callbackSpawned = false;
    let spawnedPid;
    let spawnedGroupId;
    const lifecycle = {
      onSpawn: ({ pid, processGroupId }) => {
        nativeStarted = true;
        nativeStartedTick = monotonicNow();
        if (slotReport) {
          slotReport.status = "running";
          slotReport.nativeStartedAt = isoNow(now);
        }
        removeSignalListeners();
        if (!Number.isSafeInteger(pid) || pid <= 0 || processGroupId !== pid)
          fail(
            "Native OCR slot observed an invalid owned native process group",
          );
        assertHolderAndLock();
        callbackSpawned = true;
        spawnedPid = pid;
        spawnedGroupId = processGroupId;
        update({
          state: "native_running",
          nativePid: pid,
          processGroupId,
          nativeStartedAt: slotReport?.nativeStartedAt ?? isoNow(now),
        });
      },
      onCleanupConfirmed: ({ processGroupId }) => {
        if (!nativeStarted || processGroupId !== spawnedGroupId)
          fail(
            "Native OCR slot cleanup confirmation lacks its owned process group",
          );
        const finished = isoNow(now);
        update({
          state: "cleanup_confirmed",
          nativePid: spawnedPid,
          processGroupId: spawnedGroupId ?? processGroupId,
          nativeStartedAt: slotReport?.nativeStartedAt ?? state.nativeStartedAt,
          cleanupConfirmedAt: finished,
        });
        cleanupConfirmed = true;
        if (slotReport) {
          slotReport.nativeFinishedAt = finished;
          slotReport.executionMs = Math.max(
            0,
            Math.round(monotonicNow() - nativeStartedTick),
          );
        }
      },
    };
    const result = await options.run(lifecycle);
    if (!callbackSpawned || !cleanupConfirmed)
      fail(
        "Native OCR dispatch returned without observed child spawn and process-group cleanup",
      );
    assertHolderAndLock();
    if (holderLost || holderLostDuringNative)
      fail(
        "Native OCR slot holder was lost during dispatch; pending marker retained",
      );
    removeOwnedPending(paths, paths.user.uid, state.invocationId, process.pid);
    markerCreated = false;
    completedResult = result;
  } catch (error) {
    executionError = error;
    if (slotReport) {
      if (cleanupConfirmed) slotReport.status = "failed";
      else if (nativeStarted) slotReport.status = "indeterminate";
      else slotReport.status = "refused";
    }
    if (
      markerCreated &&
      (!nativeStarted || cleanupConfirmed) &&
      holder &&
      !holderLost &&
      !holderLostDuringNative
    ) {
      try {
        assertHolderAndLock();
        removeOwnedPending(
          paths,
          paths.user.uid,
          state.invocationId,
          process.pid,
        );
        markerCreated = false;
      } catch (cleanupError) {
        executionError = new AggregateError(
          [error, cleanupError],
          "Native OCR refusal and pending-marker cleanup failed",
        );
      }
    }
  } finally {
    removeSignalListeners();
    try {
      if (holder) {
        if (
          markerCreated &&
          (!nativeStarted || cleanupConfirmed) &&
          !holderLost &&
          !holderLostDuringNative
        ) {
          try {
            assertHolderAndLock();
            removeOwnedPending(
              paths,
              paths.user.uid,
              state.invocationId,
              process.pid,
            );
            markerCreated = false;
          } catch {
            // The earlier failure path reports cleanup faults; preserve the marker here.
          }
        }
        try {
          await (dependencies.closeHolderForTests ?? closeHolder)(holder);
        } catch (error) {
          holderCloseError = error;
          executionError ??= error;
        }
      }
    } finally {
      if (slotReport) {
        const finishedTick = monotonicNow();
        slotReport.finishedAt = isoNow(now);
        if (slotReport.queueWaitMs === null)
          slotReport.queueWaitMs = Math.max(
            0,
            Math.round(finishedTick - queuedTick),
          );
        if (!nativeStarted) slotReport.executionMs = 0;
        else if (slotReport.nativeFinishedAt === null)
          slotReport.executionMs = null;
        slotReport.slotHeldMs =
          acquiredTick === undefined
            ? null
            : Math.max(0, Math.round(finishedTick - acquiredTick));
        if (slotReport.status === "running")
          slotReport.status = executionError ? "indeterminate" : "completed";
        if (holderCloseError && slotReport.status === "completed")
          slotReport.status = "indeterminate";
        if (holderCloseError && slotReport.status === "refused")
          slotReport.status = "failed";
        if (slotReport.status === "queued" || slotReport.status === "acquired")
          slotReport.status = "refused";
      }
    }
  }
  if (holderCloseError) {
    if (executionError && executionError !== holderCloseError)
      throw new AggregateError(
        [executionError, holderCloseError],
        "Native OCR dispatch and holder teardown failed",
        { cause: executionError },
      );
    throw holderCloseError;
  }
  if (executionError) throw executionError;
  return completedResult;
}

export function noNativeReviewSlotForAllowanceTests(options) {
  if (typeof options?.run !== "function") fail("Test slot requires a callback");
  return options.run({
    onSpawn: () => undefined,
    onCleanupConfirmed: () => undefined,
  });
}

function processIsDead(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code === "ESRCH") return true;
    fail(
      "Native OCR recovery cannot determine whether the original owner is alive",
      error,
    );
  }
}

function processGroupIsLive(processGroupId, dependencies) {
  try {
    if (dependencies.processGroupProbeForTests)
      dependencies.processGroupProbeForTests(processGroupId);
    else process.kill(-processGroupId, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    fail(
      "Native OCR recovery cannot determine whether the recorded process group is alive",
      error,
    );
  }
}

function validatePendingState(paths, state) {
  const expectedKeys = [
    "version",
    "invocationId",
    "ownerPid",
    "lock",
    "queuedAt",
    "acquiredAt",
    "state",
    "nativePid",
    "processGroupId",
    "nativeStartedAt",
    "cleanupConfirmedAt",
  ].sort();
  if (
    !state ||
    typeof state !== "object" ||
    Array.isArray(state) ||
    Object.keys(state).sort().join("\0") !== expectedKeys.join("\0") ||
    state.version !== VERSION ||
    !CANONICAL_UUID.test(state.invocationId) ||
    !Number.isSafeInteger(state.ownerPid) ||
    state.ownerPid <= 0 ||
    !state.lock ||
    typeof state.lock !== "object" ||
    Array.isArray(state.lock) ||
    Object.keys(state.lock).sort().join("\0") !== "device\0inode" ||
    !/^\d+$/.test(state.lock.device) ||
    !/^\d+$/.test(state.lock.inode) ||
    !isCanonicalTimestamp(state.queuedAt) ||
    !isCanonicalTimestamp(state.acquiredAt) ||
    !new Set([
      "no_native_started",
      "native_starting",
      "native_running",
      "cleanup_confirmed",
    ]).has(state.state)
  )
    fail("Native OCR pending marker is malformed or unsupported");
  const lock = assertPrivateRegularFile(paths.lock, paths.user.uid);
  const lockIdentity = identity(lock);
  if (
    lockIdentity.device !== state.lock.device ||
    lockIdentity.inode !== state.lock.inode
  )
    fail("Native OCR pending marker references a different lock inode");
  const hasNativeProcess =
    Number.isSafeInteger(state.nativePid) && state.nativePid > 0;
  const hasProcessGroup =
    Number.isSafeInteger(state.processGroupId) && state.processGroupId > 0;
  if (state.state === "no_native_started") {
    if (
      state.nativePid !== null ||
      state.processGroupId !== null ||
      state.nativeStartedAt !== null ||
      state.cleanupConfirmedAt !== null
    )
      fail("Native OCR pending marker has inconsistent pre-dispatch state");
  } else if (state.state === "native_starting") {
    if (
      state.nativePid !== null ||
      state.processGroupId !== null ||
      state.nativeStartedAt !== null ||
      state.cleanupConfirmedAt !== null
    )
      fail("Native OCR pending marker has inconsistent starting state");
  } else if (
    !hasNativeProcess ||
    !hasProcessGroup ||
    state.nativePid !== state.processGroupId ||
    !isCanonicalTimestamp(state.nativeStartedAt)
  ) {
    fail("Native OCR pending marker lacks a valid owned native process group");
  } else if (
    state.state === "native_running" &&
    state.cleanupConfirmedAt !== null
  ) {
    fail("Native OCR pending marker has inconsistent running state");
  } else if (
    state.state === "cleanup_confirmed" &&
    !isCanonicalTimestamp(state.cleanupConfirmedAt)
  ) {
    fail("Native OCR pending marker has inconsistent cleanup state");
  }
  return state;
}

export function nativeReviewSlotStatus(dependencies = {}) {
  const paths = slotPaths(dependencies);
  try {
    assertDirectoryChain(paths.home, paths.user.uid, paths.home);
    const cache = lstatIfPresent(paths.cache);
    if (!cache) return { status: "no_pending" };
    assertDirectoryChain(paths.cache, paths.user.uid, paths.home);
    const helper = lstatIfPresent(paths.helper);
    if (!helper) return { status: "no_pending" };
    assertSafeDirectory(paths.helper, paths.user.uid, { privateMode: true });
    assertPrivateRegularFile(paths.lock, paths.user.uid);
    const pending = assertPrivateRegularFile(paths.pending, paths.user.uid, {
      missing: true,
    });
    if (!pending) return { status: "no_pending" };
    const state = validatePendingState(
      paths,
      readJson(paths.pending, paths.user.uid),
    );
    return { status: "pending", ...state };
  } catch (error) {
    throw new Error(
      `Native OCR slot status could not inspect ${paths.helper}: ${error.message}`,
      { cause: error },
    );
  }
}

export async function recoverNativeReviewSlot(
  expectedInvocation,
  dependencies = {},
) {
  if (!CANONICAL_UUID.test(expectedInvocation ?? ""))
    fail("Recovery requires --expected-invocation UUID");
  const paths = slotPaths(dependencies);
  const lockIdentity = ensurePaths(paths);
  const holder = await startHolder(paths, lockIdentity, dependencies);
  let holderLost = false;
  holder.once("exit", () => {
    holderLost = true;
  });
  const assertRecoveryHolderAndLock = () => {
    if (holderLost || holder.exitCode !== null || holder.signalCode)
      fail("Native OCR recovery holder was lost; pending marker retained");
    assertHolderProcessGroup(
      holder,
      "Native OCR recovery holder was lost; pending marker retained",
    );
    const actual = identity(
      assertPrivateRegularFile(paths.lock, paths.user.uid),
    );
    if (
      actual.device !== lockIdentity.device ||
      actual.inode !== lockIdentity.inode
    )
      fail("Native OCR recovery lock inode changed; pending marker retained");
  };
  try {
    assertRecoveryHolderAndLock();
    const initialPending = assertPrivateRegularFile(
      paths.pending,
      paths.user.uid,
    );
    const state = validatePendingState(
      paths,
      readJson(paths.pending, paths.user.uid),
    );
    if (state.invocationId !== expectedInvocation)
      fail(
        "Native OCR recovery invocation identity does not match the pending marker",
      );
    if (!Number.isSafeInteger(state.ownerPid) || !processIsDead(state.ownerPid))
      fail(
        "Native OCR recovery refuses while the recorded owner process is live or unknown",
      );
    if (state.state === "no_native_started") {
      // No provider process was recorded as started.
    } else if (state.state === "native_starting") {
      fail(
        "Native OCR recovery refuses an unknown process group during native startup",
      );
    } else {
      if (!Number.isSafeInteger(state.processGroupId))
        fail(
          "Native OCR recovery is indeterminate without a recorded native process group",
        );
      if (processGroupIsLive(state.processGroupId, dependencies))
        fail(
          "Native OCR recovery refuses while the recorded process group is live",
        );
    }
    const history = join(paths.helper, `recovered-${expectedInvocation}.json`);
    await dependencies.beforeRecoveryArchiveForTests?.(holder.pid);
    assertRecoveryHolderAndLock();
    const pendingBytes = readFileSync(paths.pending);
    if (existsSync(history)) {
      assertPrivateRegularFile(history, paths.user.uid);
      if (!readFileSync(history).equals(pendingBytes))
        fail(
          "Native OCR recovery history already exists with different contents",
        );
    } else {
      writeExclusive(history, pendingBytes);
      fsyncDirectory(paths.helper);
    }
    const currentPending = assertPrivateRegularFile(
      paths.pending,
      paths.user.uid,
    );
    if (
      currentPending.dev !== initialPending.dev ||
      currentPending.ino !== initialPending.ino
    )
      fail("Native OCR pending marker changed during recovery");
    const current = validatePendingState(
      paths,
      readJson(paths.pending, paths.user.uid),
    );
    if (current.invocationId !== expectedInvocation)
      fail("Native OCR pending marker changed during recovery");
    await dependencies.beforeRecoveryClearForTests?.(holder.pid);
    assertRecoveryHolderAndLock();
    rmSync(paths.pending);
    fsyncDirectory(paths.helper);
    return { status: "recovered", invocationId: expectedInvocation, history };
  } finally {
    await closeHolder(holder);
  }
}

function cli(argv) {
  const [command, ...args] = argv;
  if (command === "--holder") {
    holderMode([command, ...args]);
    return;
  }
  if (command === "status" && args.length === 0) {
    process.stdout.write(`${JSON.stringify(nativeReviewSlotStatus())}\n`);
    return;
  }
  if (
    command === "recover" &&
    args.length === 2 &&
    args[0] === "--expected-invocation"
  ) {
    recoverNativeReviewSlot(args[1])
      .then((result) => process.stdout.write(`${JSON.stringify(result)}\n`))
      .catch((error) => {
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 1;
      });
    return;
  }
  fail(
    "Usage: native-review-slot.mjs status | recover --expected-invocation UUID",
  );
}

if (isMain(import.meta.url)) {
  try {
    cli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
