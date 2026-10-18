import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  linkSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertRepositoryScope, readProfile } from "./workflow.mjs";
import { normalizeReviewArtifacts } from "./review-accounting.mjs";

const phases = new Set(["planning", "implementation", "review", "validation"]);
const actors = new Set(["planner", "implementer", "reviewer", "jev"]);
const severities = ["critical", "high", "medium", "low", "info", "unknown"];
const TOKEN_FIELDS = ["input", "output", "cacheRead", "total"];
const EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const ISO_DATE =
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/;

export class AccountingError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const fail = (code) => {
  throw new AccountingError(code);
};
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value, keys) =>
  object(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const nonempty = (value) =>
  typeof value === "string" && value.trim().length > 0;
const finiteNonnegative = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const safeIdentifier = (value) =>
  typeof value === "string" && EVENT_ID.test(value);
const modeIsPrivate = (path) => (statSync(path).mode & 0o077) === 0;

function timestamp(value) {
  return (
    typeof value === "string" &&
    ISO_DATE.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function assertEstimate(value) {
  if (
    !exactKeys(value, [
      "complexity",
      "expectedMinutes",
      "disposition",
      "rationale",
    ]) ||
    !["easy", "moderate", "hard"].includes(value.complexity) ||
    !(
      value.expectedMinutes === null ||
      (finiteNonnegative(value.expectedMinutes) && value.expectedMinutes > 0)
    ) ||
    !["implement", "split", "defer"].includes(value.disposition) ||
    !nonempty(value.rationale)
  )
    fail("invalid_estimate");
  return value;
}

export function validateEvent(event) {
  if (
    !object(event) ||
    !safeIdentifier(event.id) ||
    !timestamp(event.observedAt) ||
    !nonempty(event.type)
  )
    fail("invalid_event");
  const common = ["id", "type", "observedAt"];
  switch (event.type) {
    case "phase_start":
    case "phase_end":
      if (
        !exactKeys(event, [...common, "attemptId", "phase"]) ||
        !safeIdentifier(event.attemptId) ||
        !phases.has(event.phase)
      )
        fail("invalid_event");
      break;
    case "task_end":
      if (!exactKeys(event, common)) fail("invalid_event");
      break;
    case "usage": {
      const keys = [...common, "actor", "sourceId", "source", "tokens"];
      if (Object.hasOwn(event, "attemptId")) keys.push("attemptId");
      if (
        !exactKeys(event, keys) ||
        !actors.has(event.actor) ||
        !nonempty(event.sourceId) ||
        !nonempty(event.source) ||
        (Object.hasOwn(event, "attemptId") &&
          !safeIdentifier(event.attemptId)) ||
        !exactKeys(event.tokens, TOKEN_FIELDS) ||
        !TOKEN_FIELDS.every(
          (key) =>
            event.tokens[key] === null ||
            (Number.isSafeInteger(event.tokens[key]) && event.tokens[key] >= 0),
        )
      )
        fail("invalid_event");
      break;
    }
    case "review":
      if (
        !exactKeys(event, [
          ...common,
          "roundId",
          "attemptId",
          "source",
          "status",
          "counts",
        ]) ||
        !safeIdentifier(event.roundId) ||
        !safeIdentifier(event.attemptId) ||
        !nonempty(event.source) ||
        !["clean", "findings", "incomplete", "failed", "invalid"].includes(
          event.status,
        ) ||
        !(
          event.counts === null ||
          (exactKeys(event.counts, severities) &&
            severities.every(
              (key) =>
                Number.isSafeInteger(event.counts[key]) &&
                event.counts[key] >= 0,
            ))
        )
      )
        fail("invalid_event");
      break;
    case "learning":
      if (
        !exactKeys(event, [
          ...common,
          "findingId",
          "cause",
          "evidence",
          "prevention",
          "destination",
          "disposition",
          "link",
        ]) ||
        !nonempty(event.findingId) ||
        ![
          "spec_gap",
          "implementation_error",
          "missing_context",
          "tooling",
          "test_gap",
        ].includes(event.cause) ||
        !nonempty(event.evidence) ||
        !nonempty(event.prevention) ||
        !["agents", "hindsight", "planner_memory"].includes(
          event.destination,
        ) ||
        !nonempty(event.disposition) ||
        !nonempty(event.link)
      )
        fail("invalid_event");
      break;
    default:
      fail("invalid_event");
  }
  return event;
}

function loadProfile(value) {
  return typeof value === "string" ? readProfile(value) : value;
}

function repository(profileValue, deps = {}) {
  const profile = loadProfile(profileValue);
  const cwd = deps.cwd ?? process.cwd();
  const git = deps.gitRun ?? spawnSync;
  return {
    profile,
    root: assertRepositoryScope(profile, cwd, (...args) => git(...args)),
  };
}

function assertWithin(root, target) {
  if (!isAbsolute(target)) fail("invalid_run_dir");
  const resolved = resolve(target);
  const rel = relative(root, resolved);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    fail("scope_mismatch");
  return resolved;
}

function assertPrivateFile(path) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || !modeIsPrivate(path)) fail("invalid_run");
  } catch (error) {
    if (error instanceof AccountingError) throw error;
    fail("invalid_run");
  }
}

function readJson(path, code = "invalid_run") {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    fail(code);
  }
}

function runPaths(root, runDir) {
  const runPath = assertWithin(root, runDir);
  let real;
  try {
    real = realpathSync(runPath);
  } catch {
    fail("run_not_found");
  }
  if (real !== runPath) fail("scope_mismatch");
  return {
    runPath,
    manifest: join(runPath, "manifest.json"),
    events: join(runPath, "events"),
    lock: join(runPath, ".lock"),
  };
}

function runEvents(paths, profile, root) {
  assertPrivateFile(paths.manifest);
  const manifest = readJson(paths.manifest);
  if (
    !exactKeys(manifest, [
      "version",
      "projectId",
      "taskId",
      "repositoryRoot",
      "baseSha",
      "startedAt",
      "estimate",
    ]) ||
    manifest.version !== 1 ||
    !nonempty(manifest.projectId) ||
    !nonempty(manifest.taskId) ||
    !nonempty(manifest.repositoryRoot) ||
    !/^[0-9a-f]{40,64}$/i.test(manifest.baseSha) ||
    !timestamp(manifest.startedAt)
  )
    fail("invalid_run");
  if (
    manifest.projectId !== profile.projectId ||
    manifest.repositoryRoot !== root
  )
    fail("scope_mismatch");
  assertEstimate(manifest.estimate);
  try {
    if (
      !lstatSync(paths.events).isDirectory() ||
      (statSync(paths.events).mode & 0o077) !== 0
    )
      fail("invalid_run");
  } catch (error) {
    if (error instanceof AccountingError) throw error;
    fail("invalid_run");
  }
  const events = [];
  for (const filename of readdirSync(paths.events).sort()) {
    if (!/^\d{8}_[A-Za-z0-9_-]{1,80}\.json$/.test(filename))
      fail("invalid_run");
    const path = join(paths.events, filename);
    assertPrivateFile(path);
    const event = validateEvent(readJson(path));
    if (filename !== eventFilename(events.length + 1, event.id))
      fail("invalid_run");
    applyEventState(manifest, events, event);
    events.push(event);
  }
  return { manifest, events };
}

function eventFilename(sequence, id) {
  return `${String(sequence).padStart(8, "0")}_${id}.json`;
}

function atomicCreate(path, content) {
  const temp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  let fd;
  try {
    fd = openSync(temp, "wx", 0o600);
    fchmodSync(fd, 0o600);
    writeFileSync(fd, content);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, path);
  } catch {
    if (fd !== undefined) closeSync(fd);
    removeFileIfPresent(temp);
    fail("persist_failed");
  }
}

function atomicExclusiveEvent(runRoot, path, content) {
  // Keep crash leftovers outside the directory that enumerates committed events.
  const temp = join(
    runRoot,
    `.${basename(path)}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`,
  );
  let fd;
  try {
    fd = openSync(temp, "wx", 0o600);
    fchmodSync(fd, 0o600);
    writeFileSync(fd, content);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    linkSync(temp, path);
    unlinkSync(temp);
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    removeFileIfPresent(temp);
    if (error?.code === "EEXIST") fail("duplicate_event");
    fail("persist_failed");
  }
}

function removeFileIfPresent(path) {
  try {
    unlinkSync(path);
    return true;
  } catch (error) {
    return error?.code === "ENOENT";
  }
}

function releaseLock(paths, token) {
  const ownerPath = join(paths.lock, "owner");
  let owner;
  try {
    owner = readFileSync(ownerPath, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") return false;
    try {
      rmdirSync(paths.lock);
      return true;
    } catch (releaseError) {
      return releaseError?.code === "ENOENT";
    }
  }
  if (owner !== `${token}\n`) return false;
  try {
    unlinkSync(ownerPath);
    rmdirSync(paths.lock);
    return true;
  } catch (error) {
    return error?.code === "ENOENT";
  }
}

function withLock(paths, fn) {
  const token = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    mkdirSync(paths.lock, { mode: 0o700 });
  } catch (error) {
    if (error?.code === "EEXIST") fail("locked");
    fail("persist_failed");
  }
  let result;
  let failure;
  let released;
  try {
    atomicCreate(join(paths.lock, "owner"), `${token}\n`);
    result = fn();
  } catch (error) {
    failure = error;
  } finally {
    released = releaseLock(paths, token);
  }
  if (failure) throw failure;
  if (!released) fail("lock_release_failed");
  return result;
}

export function initRun(
  profileValue,
  taskId,
  runDir,
  estimateInput,
  deps = {},
) {
  const { profile, root } = repository(profileValue, deps);
  if (!safeIdentifier(String(taskId))) fail("invalid_task_id");
  const target = assertWithin(root, runDir);
  const parent = dirname(target);
  let realParent;
  try {
    realParent = realpathSync(parent);
  } catch {
    fail("invalid_run_dir");
  }
  if (realParent !== parent) fail("invalid_run_dir");
  let estimate = estimateInput;
  if (typeof estimateInput === "string")
    estimate = readJson(estimateInput, "invalid_estimate");
  assertEstimate(estimate);
  const git = deps.gitRun ?? spawnSync;
  const rev = git("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5000,
  });
  if (
    rev.error ||
    rev.status !== 0 ||
    typeof rev.stdout !== "string" ||
    !/^[0-9a-f]{40,64}\s*$/i.test(rev.stdout)
  )
    fail("scope_mismatch");
  const startedAt = (deps.now?.() ?? new Date()).toISOString();
  if (!timestamp(startedAt)) fail("invalid_clock");
  try {
    mkdirSync(target, { mode: 0o700 });
  } catch (error) {
    if (error?.code === "EEXIST") fail("run_exists");
    fail("persist_failed");
  }
  try {
    const directoryFd = openSync(target, "r");
    try {
      fchmodSync(directoryFd, 0o700);
    } finally {
      closeSync(directoryFd);
    }
    const events = join(target, "events");
    mkdirSync(events, { mode: 0o700 });
    const manifest = {
      version: 1,
      projectId: profile.projectId,
      taskId: String(taskId),
      repositoryRoot: root,
      baseSha: rev.stdout.trim(),
      startedAt,
      estimate,
    };
    atomicCreate(
      join(target, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    return manifest;
  } catch (error) {
    /* Keep the failed run directory for inspection; never erase possibly durable evidence. */
    fail(error instanceof AccountingError ? error.code : "persist_failed");
  }
}

export function beginRun(
  profileValue,
  taskId,
  runDir,
  estimateInput,
  deps = {},
) {
  const manifest = initRun(profileValue, taskId, runDir, estimateInput, deps);
  const event = recordEvent(
    profileValue,
    runDir,
    {
      id: "planning_start",
      type: "phase_start",
      observedAt: manifest.startedAt,
      attemptId: "planning-1",
      phase: "planning",
    },
    deps,
  );
  return { manifest, attemptId: event.attemptId };
}

function applyEventState(manifest, events, event) {
  const byId = new Set(events.map((item) => item.id));
  if (byId.has(event.id)) fail("duplicate_event");
  if (Date.parse(event.observedAt) < Date.parse(manifest.startedAt))
    fail("event_order");
  const last = events.at(-1);
  if (last && Date.parse(event.observedAt) < Date.parse(last.observedAt))
    fail("event_order");
  if (events.some((item) => item.type === "task_end")) fail("run_closed");
  const key = `${event.attemptId}:${event.phase}`;
  if (
    event.type === "phase_start" &&
    events.some(
      (item) =>
        item.type === "phase_start" &&
        `${item.attemptId}:${item.phase}` === key,
    )
  )
    fail("duplicate_phase_start");
  if (event.type === "phase_end") {
    const start = events.find(
      (item) =>
        item.type === "phase_start" &&
        `${item.attemptId}:${item.phase}` === key,
    );
    if (
      !start ||
      events.some(
        (item) =>
          item.type === "phase_end" &&
          `${item.attemptId}:${item.phase}` === key,
      )
    )
      fail("unmatched_phase_end");
    if (Date.parse(event.observedAt) < Date.parse(start.observedAt))
      fail("event_order");
  }
  if (
    event.type === "task_end" &&
    events.some(
      (item) =>
        item.type === "phase_start" &&
        !events.some(
          (end) =>
            end.type === "phase_end" &&
            end.attemptId === item.attemptId &&
            end.phase === item.phase,
        ),
    )
  )
    fail("active_phase");
  if (
    event.type === "usage" &&
    events.some(
      (item) => item.type === "usage" && item.sourceId === event.sourceId,
    )
  )
    fail("duplicate_source");
  if (
    event.type === "usage" &&
    event.attemptId &&
    !events.some(
      (item) =>
        item.type === "phase_start" && item.attemptId === event.attemptId,
    )
  )
    fail("unknown_attempt");
  if (
    event.type === "review" &&
    events.some(
      (item) => item.type === "review" && item.attemptId === event.attemptId,
    )
  )
    fail("duplicate_review_attempt");
  return manifest;
}

export function recordEvent(profileValue, runDir, eventInput, deps = {}) {
  const { profile, root } = repository(profileValue, deps);
  const paths = runPaths(root, runDir);
  let event = eventInput;
  if (typeof eventInput === "string")
    event = readJson(eventInput, "invalid_event");
  validateEvent(event);
  if (
    typeof eventInput === "string" &&
    resolve(eventInput) === join(paths.runPath, "manifest.json")
  )
    fail("invalid_event");
  return withLock(paths, () => {
    const { manifest, events } = runEvents(paths, profile, root);
    applyEventState(manifest, events, event);
    const path = join(paths.events, eventFilename(events.length + 1, event.id));
    atomicExclusiveEvent(
      paths.runPath,
      path,
      `${JSON.stringify(event, null, 2)}\n`,
    );
    return event;
  });
}

function stableEventId(prefix, value) {
  return `${prefix}_${createHash("sha256").update(value).digest("hex")}`;
}

function comparableEvent(event) {
  return Object.fromEntries(
    Object.entries(event).filter(([key]) => key !== "observedAt"),
  );
}

export function importReview(
  profileValue,
  runDir,
  roundId,
  attemptId,
  reportPath,
  deps = {},
) {
  if (!safeIdentifier(roundId) || !safeIdentifier(attemptId))
    fail("invalid_arguments");
  const { profile, root } = repository(profileValue, deps);
  const paths = runPaths(root, runDir);
  let normalized;
  try {
    normalized = normalizeReviewArtifacts({
      reportPath,
      repositoryRoot: root,
      roundId,
      attemptId,
      observedAt: (deps.now?.() ?? new Date()).toISOString(),
    });
  } catch (error) {
    if (typeof error?.code === "string") fail(error.code);
    throw error;
  }
  const identity = `${normalized.reportPath}\n${roundId}\n${attemptId}`;
  const review = {
    id: stableEventId("review", identity),
    type: "review",
    observedAt: normalized.observedAt,
    roundId,
    attemptId,
    source: `ocr-review:${normalized.reportPath}|sha256:${normalized.provenanceSha256}`,
    status: normalized.status,
    counts: normalized.counts,
  };
  const batch = [review];
  if (normalized.usage) {
    batch.push({
      id: stableEventId("usage", `${identity}\n${normalized.usage.sourceId}`),
      type: "usage",
      observedAt: normalized.observedAt,
      actor: "reviewer",
      sourceId: normalized.usage.sourceId,
      source: `ocr-review:${normalized.reportPath}|sha256:${normalized.provenanceSha256}`,
      tokens: normalized.usage.tokens,
    });
  }
  return withLock(paths, () => {
    const { manifest, events } = runEvents(paths, profile, root);
    const simulated = [...events];
    const missing = [];
    for (const event of batch) {
      const byIdentity = simulated.find((item) => item.id === event.id);
      if (byIdentity) {
        if (
          JSON.stringify(comparableEvent(byIdentity)) !==
          JSON.stringify(comparableEvent(event))
        )
          fail("conflicting_import");
        continue;
      }
      const semanticDuplicate = simulated.find(
        (item) =>
          (event.type === "review" &&
            item.type === "review" &&
            item.attemptId === event.attemptId) ||
          (event.type === "usage" &&
            item.type === "usage" &&
            item.sourceId === event.sourceId),
      );
      if (semanticDuplicate) fail("conflicting_import");
      applyEventState(manifest, simulated, event);
      simulated.push(event);
      missing.push(event);
    }
    for (const event of missing) {
      const path = join(
        paths.events,
        eventFilename(events.length + 1, event.id),
      );
      atomicExclusiveEvent(
        paths.runPath,
        path,
        `${JSON.stringify(event, null, 2)}\n`,
      );
      events.push(event);
    }
    return {
      roundId,
      attemptId,
      imported: missing.length,
      status: review.status,
    };
  });
}

function summarize(manifest, events, now) {
  const phaseStarts = new Map();
  const phaseEnds = new Map();
  for (const event of events) {
    if (event.type === "phase_start")
      phaseStarts.set(`${event.attemptId}:${event.phase}`, event);
    if (event.type === "phase_end")
      phaseEnds.set(`${event.attemptId}:${event.phase}`, event);
  }
  const phaseSummary = Object.fromEntries(
    [...phases].map((phase) => {
      const completed = [...phaseStarts.entries()]
        .filter(([key, start]) => start.phase === phase && phaseEnds.has(key))
        .map(([key, start]) => ({
          attemptId: start.attemptId,
          elapsedMs:
            Date.parse(phaseEnds.get(key).observedAt) -
            Date.parse(start.observedAt),
        }));
      const active = [...phaseStarts.entries()]
        .filter(([key, start]) => start.phase === phase && !phaseEnds.has(key))
        .map(([, start]) => ({
          attemptId: start.attemptId,
          startedAt: start.observedAt,
        }));
      return [
        phase,
        {
          completed,
          elapsedMs: completed.length
            ? completed.reduce((sum, item) => sum + item.elapsedMs, 0)
            : null,
          active,
        },
      ];
    }),
  );
  const usage = Object.fromEntries(
    [...actors].map((actor) => {
      const records = events.filter(
        (event) => event.type === "usage" && event.actor === actor,
      );
      const totals = Object.fromEntries(
        TOKEN_FIELDS.map((key) => [
          key,
          records.length > 0 &&
          records.every((event) => event.tokens[key] !== null)
            ? records.reduce((sum, event) => sum + event.tokens[key], 0)
            : null,
        ]),
      );
      const missingFields = Object.fromEntries(
        TOKEN_FIELDS.map((key) => [
          key,
          records
            .filter((event) => event.tokens[key] === null)
            .map((event) => event.sourceId),
        ]),
      );
      return [
        actor,
        {
          eventCount: records.length,
          coverageMeaning: "recorded_sources_only_not_all_session_usage",
          totals,
          complete:
            records.length > 0 &&
            TOKEN_FIELDS.every((key) => totals[key] !== null),
          missingFields,
        },
      ];
    }),
  );
  const rounds = new Map();
  for (const event of events)
    if (event.type === "review") {
      if (!rounds.has(event.roundId)) rounds.set(event.roundId, []);
      rounds.get(event.roundId).push(event);
    }
  const reviewRounds = [...rounds].map(([roundId, attempts]) => {
    const latest = attempts.at(-1);
    const counts =
      latest.counts === null
        ? null
        : Object.fromEntries(
            severities.map((key) => [key, latest.counts[key]]),
          );
    return {
      roundId,
      attemptCount: attempts.length,
      latestAttemptId: latest.attemptId,
      latestStatus: latest.status,
      latestCounts: counts,
      attemptHistory: attempts.map((attempt) => ({
        attemptId: attempt.attemptId,
        source: attempt.source,
        observedAt: attempt.observedAt,
        status: attempt.status,
        counts: attempt.counts,
      })),
    };
  });
  const severityTotals = Object.fromEntries(
    severities.map((severity) => [
      severity,
      reviewRounds.length === 0 ||
      reviewRounds.some((round) => round.latestCounts === null)
        ? null
        : reviewRounds.reduce(
            (sum, round) => sum + round.latestCounts[severity],
            0,
          ),
    ]),
  );
  const taskEnd = events.find((event) => event.type === "task_end");
  const end = taskEnd ? Date.parse(taskEnd.observedAt) : now.getTime();
  return {
    scope: {
      projectId: manifest.projectId,
      taskId: manifest.taskId,
      repositoryRoot: manifest.repositoryRoot,
      baseSha: manifest.baseSha,
    },
    estimate: manifest.estimate,
    startedAt: manifest.startedAt,
    endedAt: taskEnd?.observedAt ?? null,
    closed: Boolean(taskEnd),
    closeMeaning: "timing_only_not_acceptance",
    wallElapsedMs: Math.max(0, end - Date.parse(manifest.startedAt)),
    observedMinutes: Math.max(0, end - Date.parse(manifest.startedAt)) / 60_000,
    expectedMinutes: manifest.estimate.expectedMinutes,
    expectedVsObservedMinutes:
      manifest.estimate.expectedMinutes === null
        ? null
        : Math.max(0, end - Date.parse(manifest.startedAt)) / 60_000 -
          manifest.estimate.expectedMinutes,
    phases: phaseSummary,
    usage,
    review: {
      rounds: reviewRounds.length,
      attempts: events.filter((event) => event.type === "review").length,
      roundsDetail: reviewRounds,
      latestSeverityTotals: severityTotals,
    },
    learningCount: events.filter((event) => event.type === "learning").length,
    eventCount: events.length,
  };
}

export function summarizeRun(profileValue, runDir, deps = {}) {
  const { profile, root } = repository(profileValue, deps);
  const paths = runPaths(root, runDir);
  return withLock(paths, () => {
    const { manifest, events } = runEvents(paths, profile, root);
    return summarize(manifest, events, deps.now?.() ?? new Date());
  });
}

export function main(argv = process.argv.slice(2), deps = {}) {
  try {
    const [command, profilePath, ...args] = argv;
    if (!profilePath) fail("invalid_arguments");
    if (command === "init" && args.length === 3) {
      const result = initRun(profilePath, args[0], args[1], args[2], deps);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return 0;
    }
    if (command === "begin" && args.length === 3) {
      const result = beginRun(profilePath, args[0], args[1], args[2], deps);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return 0;
    }
    if (command === "import-review" && args.length === 4) {
      const result = importReview(
        profilePath,
        args[0],
        args[1],
        args[2],
        args[3],
        deps,
      );
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return 0;
    }
    if (command === "record" && args.length === 2) {
      const result = recordEvent(profilePath, args[0], args[1], deps);
      process.stdout.write(
        `${JSON.stringify({ id: result.id, type: result.type })}\n`,
      );
      return 0;
    }
    if ((command === "start" || command === "end") && args.length === 3) {
      const [runDir, phase, attemptId] = args;
      const observedAt = (deps.now?.() ?? new Date()).toISOString();
      const result = recordEvent(
        profilePath,
        runDir,
        {
          id: `cli_${randomUUID().replaceAll("-", "")}`,
          type: command === "start" ? "phase_start" : "phase_end",
          observedAt,
          attemptId,
          phase,
        },
        deps,
      );
      process.stdout.write(
        `${JSON.stringify({ id: result.id, type: result.type })}\n`,
      );
      return 0;
    }
    if (command === "close" && args.length === 1) {
      const result = recordEvent(
        profilePath,
        args[0],
        {
          id: `cli_${randomUUID().replaceAll("-", "")}`,
          type: "task_end",
          observedAt: (deps.now?.() ?? new Date()).toISOString(),
        },
        deps,
      );
      process.stdout.write(
        `${JSON.stringify({ id: result.id, type: result.type })}\n`,
      );
      return 0;
    }
    if (command === "summary" && args.length === 1) {
      process.stdout.write(
        `${JSON.stringify(summarizeRun(profilePath, args[0], deps))}\n`,
      );
      return 0;
    }
    fail("invalid_arguments");
  } catch (error) {
    process.stderr.write(
      `${error instanceof AccountingError ? error.code : "accounting_failed"}\n`,
    );
    return 1;
  }
}

const own = fileURLToPath(import.meta.url);
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === pathToFileURL(own).href
)
  process.exitCode = main();
