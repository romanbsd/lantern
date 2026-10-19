import { readFileSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute, sep, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { z } from "zod";

import {
  classifyReview,
  createPacketReviewContext,
  createReviewContext,
  validateReviewContext,
} from "./review-slice.mjs";
import {
  validatePacketContext,
  validateReviewPacket,
} from "./review-packet.mjs";
import {
  DEFAULT_REVIEW_BUDGET,
  checkoutChanged,
  repositoryRoot,
  git,
  fingerprint,
  artifactDirectory,
  artifactBase,
  runPhase,
  writeReport,
  isMain,
  errorMessage,
} from "./review-lib.mjs";
import {
  allowancePath,
  dispatchWithAllowance,
  validatedAllowancePath,
  validatedCoverageCount,
} from "./review-allowance.mjs";

const Item = z.object({
  item_id: z.string().min(1),
  path: z.string().min(1),
  fingerprint: z.string().min(1),
});
const GroupSize = z
  .union([z.literal(1), z.literal(2), z.literal("1"), z.literal("2")])
  .transform(Number);
const DEFAULT_GROUP_SIZE = 2;
function parseGroupSize(value) {
  const result = GroupSize.safeParse(value);
  if (!result.success) throw new Error("Use --group-size 1|2");
  return result.data;
}
export function readGroupArtifact(root, path) {
  const base = realpathSync(artifactBase(root));
  const target = realpathSync(resolve(root, path));
  const rel = relative(base, target);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    throw new Error(
      "Group evidence must stay inside this checkout's review artifact directory",
    );
  return JSON.parse(readFileSync(target, "utf8"));
}
function reportPair(root, path) {
  return {
    report: readGroupArtifact(root, path),
    raw: readGroupArtifact(root, join(path, "..", "ocr.json")),
  };
}
export function literalExclude(path) {
  if (
    /[\0\r\n,]/.test(path) ||
    path.startsWith("/") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Path cannot be represented safely in OCR exclusions");
  return path.replace(/[\\*?[\]]/g, "\\$&");
}
function matches(value, range, hash) {
  return (
    value.inputSha256 === hash &&
    value.range?.base === range.base &&
    value.range?.head === range.head
  );
}
function validatePacketCompatibility(seedPacket, artifact, label, range) {
  if (seedPacket && !artifact.reviewPacket) {
    if (artifact.schemaVersion >= 2)
      throw new Error(`New ${label} is missing its required review packet`);
    throw new Error(`Legacy ${label} cannot satisfy a packet-bearing seed`);
  }
  if (!seedPacket && artifact.reviewPacket)
    throw new Error(
      `Packet-bearing ${label} is incompatible with a legacy seed`,
    );
  if (!seedPacket && artifact.schemaVersion >= 2)
    throw new Error(`New ${label} is missing its required review packet`);
  if (!seedPacket) return;
  validateReviewPacket(artifact.reviewPacket, range);
  if (!artifact.reviewContext)
    throw new Error(
      `Packet-bearing ${label} is missing its required review context`,
    );
  validatePacketContext(artifact.reviewPacket, artifact.reviewContext);
  if (artifact.reviewPacket.sha256 !== seedPacket.sha256)
    throw new Error(`${label} review packet differs from seed packet`);
}
export function expectedGroupItems(seed, raw, paths, range, hash) {
  if (
    seed.kind !== "ocr-review" ||
    !matches(seed, range, hash) ||
    raw.manifest?.input?.resolved_base !== range.base ||
    raw.manifest?.input?.resolved_head !== range.head
  )
    throw new Error("Seed range or source fingerprint is stale");
  const items = z.array(Item).min(1).parse(raw.manifest?.coverage?.selected);
  const unique = (values) => new Set(values).size === values.length;
  if (
    !unique(items.map((x) => x.item_id)) ||
    !unique(items.map((x) => x.path)) ||
    !unique(paths) ||
    paths.length !== items.length ||
    items.some((x) => !paths.includes(x.path))
  )
    throw new Error("Seed identities do not match the full unfiltered preview");
  return items.sort((a, b) => a.path.localeCompare(b.path));
}
export function combineReviewGroups(items, entries, range, hash) {
  const expected = new Map(items.map((x) => [x.item_id, x]));
  if (
    !items.length ||
    expected.size !== items.length ||
    new Set(items.map((x) => x.path)).size !== items.length
  )
    throw new Error("Expected review identities must be unique and nonempty");
  const seen = new Set();
  const sessions = [];
  let findings = 0;
  for (const { report, raw } of entries) {
    if (
      report.kind !== "ocr-review" ||
      !matches(report, range, hash) ||
      !["clean", "findings"].includes(report.result?.status) ||
      !report.phases?.length ||
      report.phases.some((x) => x.exitCode !== 0)
    )
      throw new Error("Group wrapper is stale or failed");
    const result = classifyReview(raw, range);
    if (!["clean", "findings"].includes(result.status))
      throw new Error(
        "Group has unfinished coverage, findings or tool failures",
      );
    sessions.push(result.sessionId);
    findings += result.findings;
    for (const item of raw.manifest.coverage.selected) {
      const want = expected.get(item.item_id);
      if (
        !want ||
        want.path !== item.path ||
        want.fingerprint !== item.fingerprint ||
        seen.has(item.item_id)
      )
        throw new Error("Unexpected, changed or overlapping group identity");
      seen.add(item.item_id);
    }
  }
  let status = "incomplete";
  if (seen.size === expected.size) status = findings ? "findings" : "clean";
  return {
    status,
    selected: expected.size,
    covered: seen.size,
    findings,
    sessionId: createHash("sha256")
      .update(JSON.stringify({ items, sessions }))
      .digest("hex"),
  };
}
function livePreview(root, range) {
  const directory = artifactDirectory(root, "review-groups-check");
  const output = join(directory, "preview.json");
  execFileSync(
    "ocr",
    [
      "review",
      "--from",
      range.base,
      "--to",
      range.head,
      "--repo",
      root,
      "--preview",
      "--format",
      "json",
      "--output",
      output,
    ],
    { cwd: root, timeout: 30_000, stdio: "pipe" },
  );
  return readGroupArtifact(root, output);
}
function previewPaths(preview) {
  return z
    .object({
      files: z.array(
        z.object({ path: Item.shape.path, will_review: z.boolean() }),
      ),
    })
    .parse(preview)
    .files.filter((x) => x.will_review)
    .map((x) => x.path);
}
export function groupReviewEvidence(
  root,
  value,
  range,
  hash,
  { preview = livePreview } = {},
) {
  if (value.kind !== "ocr-review-groups" || !matches(value, range, hash))
    throw new Error("Grouped review inputs changed");
  if (value.result?.status !== "clean")
    throw new Error(
      "Grouped review is not clean: resolve findings or incomplete coverage",
    );
  const { report: seed, raw: rawSeed } = reportPair(root, value.seed);
  if (value.schemaVersion >= 2 && !value.reviewPacket)
    throw new Error("New grouped report is missing its required review packet");
  if (seed.schemaVersion >= 2 && !seed.reviewPacket)
    throw new Error("New grouped seed is missing its required review packet");
  if (seed.schemaVersion >= 2 && !seed.reviewContext)
    throw new Error("New grouped seed is missing its required review context");
  const context = validateReviewContext(value.reviewContext);
  const seedPacket = seed.reviewPacket ?? null;
  if (seedPacket) {
    validateReviewPacket(seedPacket, range);
    validatePacketContext(seedPacket, seed.reviewContext);
  }
  validatePacketCompatibility(seedPacket, value, "grouped report", range);
  if (
    seed.reviewContext &&
    validateReviewContext(seed.reviewContext).sha256 !== context.sha256
  )
    throw new Error("Grouped context differs from seed review context");
  const items = expectedGroupItems(
    seed,
    rawSeed,
    previewPaths(preview(root, range)),
    range,
    hash,
  );
  const entries = value.groups.map((path) => reportPair(root, path));
  for (const { report } of entries) {
    validatePacketCompatibility(seedPacket, report, "group", range);
    if (validateReviewContext(report.reviewContext).sha256 !== context.sha256)
      throw new Error("Group review context differs from grouped context");
  }
  const result = combineReviewGroups(items, entries, range, hash);
  if (result.status !== "clean")
    throw new Error("Combined review omits required source files");
  return result;
}

// One bounded provider invocation per command. Completed groups are never rerun.
export async function reviewGroupStep(
  options,
  {
    runner = runPhase,
    graphProbe = async ({ root: _root }) => {
      void _root;
      return { status: "not_required" };
    },
    assertGraph = (phase) => {
      void phase;
    },
  } = {},
) {
  let groupSize = parseGroupSize(options.groupSize ?? DEFAULT_GROUP_SIZE);
  let previousGroupSize = DEFAULT_GROUP_SIZE;
  const root = resolve(options.repo ?? repositoryRoot());
  const seedPath = resolve(root, options.seed);
  const seed = readGroupArtifact(root, seedPath);
  const previous = options.resume
    ? readGroupArtifact(root, options.resume)
    : null;
  const reviewPacket = seed.reviewPacket
    ? validateReviewPacket(seed.reviewPacket, seed.range)
    : null;
  if (seed.schemaVersion >= 2 && !reviewPacket)
    throw new Error("New grouped seed is missing its required review packet");
  if (reviewPacket && !seed.reviewContext)
    throw new Error("New grouped seed is missing its required review context");
  if (reviewPacket) validatePacketContext(reviewPacket, seed.reviewContext);
  let suppliedContext = null;
  if (options["background-file"]) {
    const brief = readFileSync(resolve(options["background-file"]), "utf8");
    if (reviewPacket)
      suppliedContext = createPacketReviewContext(brief, reviewPacket);
    else suppliedContext = createReviewContext(brief);
  }
  let reviewContext;
  if (seed.reviewContext)
    reviewContext = validateReviewContext(seed.reviewContext);
  else if (previous)
    reviewContext = validateReviewContext(previous.reviewContext);
  else reviewContext = suppliedContext;
  if (!reviewContext)
    throw new Error(
      "Legacy seed has no review context; supply --background-file explicitly",
    );
  if (suppliedContext && suppliedContext.sha256 !== reviewContext.sha256)
    throw new Error("Supplied brief differs from seed review context");
  const previousAllowance = previous?.allowancePath
    ? validatedAllowancePath(root, previous.allowancePath)
    : undefined;
  const seedAllowance = seed.allowancePath
    ? validatedAllowancePath(root, seed.allowancePath)
    : undefined;
  const savedAllowance = previousAllowance ?? seedAllowance;
  const explicitAllowance = options.allowance
    ? validatedAllowancePath(root, options.allowance)
    : undefined;
  if (previousAllowance && seedAllowance && previousAllowance !== seedAllowance)
    throw new Error("Grouped report and seed name different review allowances");
  if (
    savedAllowance &&
    explicitAllowance &&
    resolve(savedAllowance) !== explicitAllowance
  )
    throw new Error("Cannot resume grouped review with a different allowance");
  const selectedAllowance =
    savedAllowance ?? explicitAllowance ?? allowancePath(root);
  const range = seed.range,
    hash = fingerprint(root);
  if (
    git(root, ["rev-parse", "HEAD"]) !== range.head ||
    git(root, ["status", "--porcelain"]) ||
    !matches(seed, range, hash)
  )
    throw new Error(
      "Check out the clean, unchanged seed commit before grouping",
    );
  const directory = artifactDirectory(root, "review-groups");
  const common = [
    "review",
    "--from",
    range.base,
    "--to",
    range.head,
    "--repo",
    root,
  ];
  const preview = join(directory, "preview.json");
  const phase = await runner(
    "preview",
    "ocr",
    [...common, "--preview", "--format", "json", "--output", preview],
    { root, directory },
  );
  if (phase.exitCode) throw new Error("Unfiltered OCR preview failed");
  const items = expectedGroupItems(
    seed,
    readGroupArtifact(root, join(seedPath, "..", "ocr.json")),
    previewPaths(readGroupArtifact(root, preview)),
    range,
    hash,
  );
  const report = {
    schemaVersion: reviewPacket ? 2 : 1,
    kind: "ocr-review-groups",
    range,
    inputSha256: hash,
    reviewContext,
    ...(reviewPacket ? { reviewPacket } : {}),
    nodeVersion: process.version,
    seed: seedPath,
    preview,
    groups: [],
    attempts: [],
    groupSize,
    allowancePath: selectedAllowance,
    result: { status: "incomplete" },
  };
  if (options.resume) {
    if (
      previous.kind !== report.kind ||
      !matches(previous, range, hash) ||
      realpathSync(previous.seed) !== realpathSync(seedPath)
    )
      throw new Error("Cannot resume changed grouped inputs");
    validatePacketCompatibility(
      reviewPacket,
      previous,
      "grouped report",
      range,
    );
    if (
      validateReviewContext(previous.reviewContext).sha256 !==
      reviewContext.sha256
    )
      throw new Error("Cannot resume changed grouped review context");
    report.groups = previous.groups;
    report.attempts = previous.attempts;
    // An omitted flag retains the prior mode; old reports used two files.
    previousGroupSize = parseGroupSize(
      previous.groupSize ?? DEFAULT_GROUP_SIZE,
    );
    if (options.groupSize === undefined) groupSize = previousGroupSize;
    report.groupSize = groupSize;
  }
  const entries = report.groups.map((path) => reportPair(root, path));
  for (const { report: group } of entries) {
    validatePacketCompatibility(reviewPacket, group, "completed group", range);
    if (
      validateReviewContext(group.reviewContext).sha256 !== reviewContext.sha256
    )
      throw new Error("Completed group review context changed");
  }
  const lastAttempt = report.attempts.at(-1);
  if (lastAttempt && !report.groups.includes(lastAttempt)) {
    const entry = reportPair(root, lastAttempt);
    validatePacketCompatibility(
      reviewPacket,
      entry.report,
      "previous group attempt",
      range,
    );
    if (
      validateReviewContext(entry.report.reviewContext).sha256 !==
      reviewContext.sha256
    )
      throw new Error("Previous group review context changed");
    if (["clean", "findings"].includes(entry.report.result?.status)) {
      entries.push(entry);
      report.groups.push(lastAttempt);
    }
  }
  combineReviewGroups(items, entries, range, hash);
  const covered = new Set(
    entries.flatMap((x) =>
      x.raw.manifest.coverage.selected.map((i) => i.item_id),
    ),
  );
  const next = items.filter((x) => !covered.has(x.item_id)).slice(0, groupSize);
  if (next.length) {
    const exclude = items
      .filter((x) => !next.some((i) => i.item_id === x.item_id))
      .map((x) => literalExclude(x.path))
      .join(",");
    const groupDirectory = artifactDirectory(root, "review-group");
    const output = join(groupDirectory, "ocr.json");
    const groupPreviewPath = join(groupDirectory, "preview.json");
    const exclusions = exclude ? ["--exclude", exclude] : [];
    const groupPreview = await runner(
      "preview-group",
      "ocr",
      [
        ...common,
        ...exclusions,
        "--preview",
        "--format",
        "json",
        "--output",
        groupPreviewPath,
      ],
      { root, directory: groupDirectory },
    );
    if (groupPreview.exitCode)
      throw new Error("Group preview failed before dispatch");
    const plannedPaths = previewPaths(
      readGroupArtifact(root, groupPreviewPath),
    );
    if (
      plannedPaths.length !== next.length ||
      next.some((item) => !plannedPaths.includes(item.path))
    )
      throw new Error(
        "Group preview differs from plan; no provider dispatched",
      );
    const previousAttemptPath = report.attempts.at(-1);
    const previousAttempt = previousAttemptPath
      ? readGroupArtifact(root, previousAttemptPath)
      : null;
    const previousRaw = previousAttemptPath
      ? readGroupArtifact(root, join(previousAttemptPath, "..", "ocr.json"))
      : null;
    if (
      previousAttempt &&
      (!matches(previousAttempt, range, hash) ||
        previousRaw.manifest?.input?.resolved_base !== range.base ||
        previousRaw.manifest?.input?.resolved_head !== range.head)
    )
      throw new Error("Cannot resume stale native group evidence");
    if (previousAttempt)
      validatePacketCompatibility(
        reviewPacket,
        previousAttempt,
        "native group attempt",
        range,
      );
    // Narrowing is explicit recovery. Widening an unfinished native group
    // would discard its resume identity and repeat already attempted work.
    if (
      previousRaw &&
      !report.groups.includes(previousAttemptPath) &&
      parseGroupSize(previousAttempt.plannedGroupSize ?? previousGroupSize) <
        next.length
    )
      throw new Error("Cannot widen an unfinished review group");
    const sameGroup =
      previousRaw &&
      previousRaw.manifest.coverage.selected.length === next.length &&
      next.every((i) =>
        previousRaw.manifest.coverage.selected.some(
          (s) =>
            s.item_id === i.item_id &&
            s.path === i.path &&
            s.fingerprint === i.fingerprint,
        ),
      );
    if (
      sameGroup &&
      validateReviewContext(previousAttempt.reviewContext).sha256 !==
        reviewContext.sha256
    )
      throw new Error("Cannot resume changed native group review context");
    const background = reviewContext.background;
    const graph = await graphProbe({ root });
    const group = {
      schemaVersion: reviewPacket ? 2 : 1,
      kind: "ocr-review",
      range,
      inputSha256: hash,
      reviewContext,
      ...(reviewPacket ? { reviewPacket } : {}),
      nodeVersion: process.version,
      plannedGroupSize: next.length,
      graph,
      phases: [groupPreview],
    };
    const target = join(groupDirectory, "report.json");
    if (checkoutChanged(root, hash, range.head)) {
      group.result = {
        status: "failed",
        reason: "Checkout changed before grouped OCR review dispatch",
      };
      report.result = {
        status: "failed",
        reason: "Restore the frozen checkout before resuming grouped review",
        groupReport: target,
      };
    } else {
      const dispatchArgs = [
        ...common,
        ...exclusions,
        "--audience",
        "agent",
        "--format",
        "json",
        "--effort",
        "medium",
        "--concurrency",
        "3",
        "--timeout",
        "4",
        "--max-tokens-budget",
        String(options.budget ?? DEFAULT_REVIEW_BUDGET),
        "--output",
        output,
        ...(sameGroup && previousAttempt?.result?.sessionId
          ? ["--resume", previousAttempt.result.sessionId]
          : []),
        "--background",
        background,
      ];
      const priorCoverage = validatedCoverageCount(
        previousRaw,
        undefined,
        range,
      );
      const taskBudget = options.taskBudget ?? options["task-budget"];
      const taskMinutes = options.taskMinutes ?? options["task-minutes"];
      const taskLimits =
        taskBudget !== undefined || taskMinutes !== undefined
          ? {
              ...(taskBudget !== undefined ? { tokens: taskBudget } : {}),
              ...(taskMinutes !== undefined
                ? { activeMs: taskMinutes * 60_000 }
                : {}),
            }
          : undefined;
      const allowanceDispatch = await dispatchWithAllowance({
        root,
        requestedPath: selectedAllowance,
        limits: taskLimits,
        report,
        identity: next.map((item) => [
          item.item_id,
          item.path,
          item.fingerprint,
        ]),
        previousCoverage: priorCoverage,
        selectedCount: next.length,
        budget: options.budget ?? DEFAULT_REVIEW_BUDGET,
        args: dispatchArgs,
        runner,
        directory: groupDirectory,
      });
      const groupPhase = allowanceDispatch.phase;
      group.allowancePath = allowanceDispatch.allowancePath;
      report.allowancePath = allowanceDispatch.allowancePath;
      report.allowance = {
        effectiveBudget: allowanceDispatch.effectiveBudget,
        remainingTokens: allowanceDispatch.remainingTokens,
        remainingMs: allowanceDispatch.remainingMs,
      };
      let raw = null;
      let result;
      try {
        raw = JSON.parse(readFileSync(output, "utf8"));
        result = classifyReview(raw, range);
        assertGraph(groupPhase);
        const selected = z.array(Item).parse(raw.manifest?.coverage?.selected);
        if (
          selected.length !== next.length ||
          next.some(
            (i) =>
              !selected.some((s) => JSON.stringify(s) === JSON.stringify(i)),
          )
        )
          throw new Error("OCR group selection differs from the exact plan");
      } catch (error) {
        result = { ...result, status: "failed", reason: errorMessage(error) };
      }
      group.phases = [groupPreview, groupPhase];
      group.result = result;
      if (groupPhase.exitCode)
        group.result = {
          ...group.result,
          status: "failed",
          reason: `OCR process failed (exit ${groupPhase.exitCode}); ${group.result.reason ?? group.result.status}`,
        };
      report.attempts.push(target);
      if (
        groupPhase.exitCode === 0 &&
        ["clean", "findings"].includes(group.result.status)
      ) {
        report.groups.push(target);
        entries.push({ report: group, raw });
      } else
        report.result = {
          status: "failed",
          reason: "Group requires unchanged native resume or log inspection",
          groupReport: target,
        };
    }
    writeReport(target, group);
  }
  if (report.result.status !== "failed")
    report.result = combineReviewGroups(items, entries, range, hash);
  if (
    report.result.status !== "failed" &&
    checkoutChanged(root, hash, range.head)
  )
    report.result = { status: "stale" };
  const reportPath = join(directory, "report.json");
  writeReport(reportPath, report);
  return { ...report, reportPath };
}
export async function main(args = process.argv.slice(2), dependencies = {}) {
  try {
    const options = {};
    for (let i = 0; i < args.length; i += 2) {
      if (
        ![
          "--seed",
          "--resume",
          "--repo",
          "--group-size",
          "--background-file",
          "--allowance",
          "--budget",
          "--task-budget",
          "--task-minutes",
        ].includes(args[i]) ||
        !args[i + 1] ||
        args[i + 1].startsWith("--")
      )
        throw new Error(
          "Use --seed REPORT [--resume GROUP_REPORT] [--repo CHECKOUT] [--group-size 1|2] [--background-file FILE]",
        );
      const key =
        args[i] === "--group-size"
          ? "groupSize"
          : args[i] === "--task-budget"
            ? "taskBudget"
            : args[i] === "--task-minutes"
              ? "taskMinutes"
              : args[i].slice(2);
      if (Object.hasOwn(options, key)) throw new Error("Duplicate option");
      options[key] = ["--budget", "--task-budget", "--task-minutes"].includes(
        args[i],
      )
        ? Number(args[i + 1])
        : args[i + 1];
    }
    if (!options.seed) throw new Error("--seed is required");
    if (
      options.budget !== undefined &&
      (!Number.isSafeInteger(options.budget) || options.budget <= 0)
    )
      throw new Error("--budget must be a positive integer");
    if (
      options.taskBudget !== undefined &&
      (!Number.isSafeInteger(options.taskBudget) || options.taskBudget <= 0)
    )
      throw new Error("--task-budget must be a positive integer");
    if (
      options.taskMinutes !== undefined &&
      (!Number.isSafeInteger(options.taskMinutes) ||
        options.taskMinutes <= 0 ||
        options.taskMinutes > 1440)
    )
      throw new Error(
        "--task-minutes must be a positive integer no greater than 1440",
      );
    const report = await reviewGroupStep(options, dependencies);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exitCode = { clean: 0, incomplete: 2 }[report.result.status] ?? 1;
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}

if (isMain(import.meta.url)) await main();
