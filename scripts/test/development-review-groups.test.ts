import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fingerprint } from "../development-lib.mjs";
import { createReviewContext } from "../review-slice.mjs";
import { createPacketReviewContext } from "../../skills/opencodereview/scripts/review-slice.mjs";
import { noNativeReviewSlotForAllowanceTests } from "../../skills/opencodereview/scripts/native-review-slot.mjs";
import {
  combineReviewGroups,
  expectedGroupItems,
  reviewGroupStep as reviewGroupStepWithGraph,
  groupReviewEvidence,
  readGroupArtifact,
  literalExclude,
} from "../development-review-groups.mjs";
const reviewGroupStep: typeof reviewGroupStepWithGraph = (
  options,
  dependencies,
) =>
  reviewGroupStepWithGraph(options, {
    versionProbe: async () =>
      "open-code-review v1.13.1+lantern.1 (8eb8334+reasoning-replay) darwin/arm64",
    graphProbe: async () => ({ status: "ready" }),
    ...dependencies,
    nativeReviewSlot: noNativeReviewSlotForAllowanceTests,
  });

const range = { base: "base", head: "head" },
  hash = "source";
const a = { item_id: "a", path: "scripts/a.mjs", fingerprint: "diff-a" };
const b = { item_id: "b", path: "scripts/b.mjs", fingerprint: "diff-b" };
type OcrRecipeProfile = {
  ocr: Record<"preview" | "review", string[]>;
};
function readOcrRecipeProfile(path: string): OcrRecipeProfile {
  return JSON.parse(readFileSync(path, "utf8")) as OcrRecipeProfile;
}
it("binds task recipes to checked manifests and retains frozen legacy endpoints", () => {
  const workflow = readOcrRecipeProfile(
    join(import.meta.dirname, "../..", "workflow.lantern.json"),
  );
  const profile = readOcrRecipeProfile(
    join(
      import.meta.dirname,
      "../..",
      "skills/sol-luna-workflow/assets/profile.example.json",
    ),
  );
  expect(workflow.ocr.preview).toContain("scripts/development-task.mjs");
  expect(workflow.ocr.preview).toContain("scope");
  expect(workflow.ocr.review).toContain("scripts/development-task.mjs");
  expect(workflow.ocr.review).toContain("review");
  for (const operation of ["preview", "review"] as const) {
    const recipe = workflow.ocr[operation];
    expect(recipe[recipe.indexOf("--manifest") + 1]).toBe(
      ".lantern-dev/task.json",
    );
  }
  expect(
    workflow.ocr.review[workflow.ocr.review.indexOf("--preflight") + 1],
  ).toBe(".lantern-dev/task-preflight.json");
  expect(
    workflow.ocr.review[workflow.ocr.review.indexOf("--authorization") + 1],
  ).toBe(".lantern-dev/task-review-authorization.json");
  for (const operation of ["preview", "review"] as const) {
    const recipe = profile.ocr[operation];
    expect(recipe[recipe.indexOf("--from") + 1]).toBe("<base>");
    expect(recipe[recipe.indexOf("--to") + 1]).toBe("<head>");
  }
});
function entry(items = [a]) {
  return {
    report: {
      kind: "ocr-review",
      range,
      inputSha256: hash,
      reviewContext: createReviewContext("Keep app scope and one settlement."),
      phases: [{ exitCode: 0 }],
      result: { status: "clean" },
    },
    raw: {
      status: "complete",
      session_id: items[0]!.item_id,
      comments: [] as unknown[] | null,
      manifest: {
        terminal_state: "complete",
        input: { resolved_base: range.base, resolved_head: range.head },
        coverage: {
          selected: items,
          completed: items,
          reused: [],
          failed: [] as unknown[],
          waived: [] as unknown[],
        },
      },
      tool_calls: { failure: 0 },
      summary: {
        total_tokens: 100,
        input_tokens: 80,
        output_tokens: 20,
        cache_read_tokens: 60,
      },
    },
  };
}
describe("exact grouped review evidence", () => {
  it("rejects a mutated packet in a completed child group at acceptance", async () => {
    const f = checkout(),
      calls: string[][] = [];
    const seed = JSON.parse(readFileSync(f.seed, "utf8"));
    const payload = {
      version: 1,
      range: f.range,
      paths: [],
      hunks: [],
      changedSymbols: [],
      testCandidates: [],
      lexicalReferences: [],
      omissions: {},
    };
    const sha256 = createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
    seed.schemaVersion = 2;
    seed.reviewPacket = { payload, sha256 };
    seed.reviewContext = createPacketReviewContext("", seed.reviewPacket);
    writeFileSync(f.seed, JSON.stringify(seed));
    const grouped = await reviewGroupStep(
      { repo: f.root, seed: f.seed },
      { runner: fakeRunner(f, calls) },
    );
    expect(grouped.result.status).toBe("clean");
    expect(() =>
      groupReviewEvidence(
        f.root,
        { ...grouped, reviewPacket: undefined, reviewContext: undefined },
        f.range,
        f.hash,
      ),
    ).toThrow("New grouped report is missing its required review packet");
    expect(
      groupReviewEvidence(f.root, grouped, f.range, f.hash, {
        preview: () => ({
          files: f.items.map((item) => ({
            path: item.path,
            will_review: true,
          })),
        }),
      }).status,
    ).toBe("clean");
    const paths: readonly string[] = grouped.groups;
    const childPath = paths.at(0);
    if (typeof childPath !== "string")
      throw new Error("Missing review group path");
    const child = readGroupArtifact(f.root, childPath);
    child.reviewPacket.sha256 = "0".repeat(64);
    writeFileSync(childPath, JSON.stringify(child));
    expect(() =>
      groupReviewEvidence(f.root, grouped, f.range, f.hash, {
        preview: () => ({
          files: f.items.map((item) => ({
            path: item.path,
            will_review: true,
          })),
        }),
      }),
    ).toThrow(/packet/);
  });

  it("covers every identity exactly once across separate complete reviews", () => {
    expect(
      combineReviewGroups([a, b], [entry([a]), entry([b])], range, hash),
    ).toMatchObject({ status: "clean", selected: 2, covered: 2 });
  });
  it("does not accept a clean subset as slice acceptance", () => {
    expect(combineReviewGroups([a, b], [entry()], range, hash)).toMatchObject({
      status: "incomplete",
      covered: 1,
    });
  });
  it("binds seed selection to the entire unfiltered preview", () => {
    const e = entry([a, b]);
    expect(
      expectedGroupItems(e.report, e.raw, [a.path, b.path], range, hash),
    ).toEqual([a, b]);
    expect(() =>
      expectedGroupItems(e.report, e.raw, [a.path], range, hash),
    ).toThrow("unfiltered preview");
    expect(() =>
      expectedGroupItems(e.report, e.raw, [a.path, a.path], range, hash),
    ).toThrow();
    expect(() =>
      expectedGroupItems(
        e.report,
        e.raw,
        [a.path, b.path],
        { ...range, head: "changed" },
        hash,
      ),
    ).toThrow("stale");
  });
  it.each([
    "overlap",
    "fingerprint",
    "path",
    "id",
    "empty",
    "duplicate_expected",
  ])("refuses %s identities", (kind) => {
    let items = [a, b];
    const entries = [entry([a]), entry([b])];
    if (kind === "overlap") entries.push(entry([a]));
    if (kind === "fingerprint")
      entries[1] = entry([{ ...b, fingerprint: "changed" }]);
    if (kind === "path")
      entries[1] = entry([{ ...b, path: "scripts/foreign.mjs" }]);
    if (kind === "id") entries[1] = entry([{ ...b, item_id: "foreign" }]);
    if (kind === "empty") items = [];
    if (kind === "duplicate_expected") items = [a, a];
    expect(() => combineReviewGroups(items, entries, range, hash)).toThrow();
  });
  it.each([
    "tool_failure",
    "waiver",
    "missing_completion",
    "failed_item",
    "process_failure",
    "wrapper_lie",
    "source_change",
    "range_change",
    "null_comments",
  ])("refuses %s even when the wrapper claims clean", (kind) => {
    const e = entry();
    if (kind === "tool_failure") e.raw.tool_calls.failure = 1;
    if (kind === "waiver") e.raw.manifest.coverage.waived = [a];
    if (kind === "missing_completion") e.raw.manifest.coverage.completed = [];
    if (kind === "failed_item") e.raw.manifest.coverage.failed = [a];
    if (kind === "process_failure") e.report.phases[0]!.exitCode = 1;
    if (kind === "wrapper_lie") e.report.result.status = "failed";
    if (kind === "source_change") e.report.inputSha256 = "changed";
    if (kind === "range_change") e.raw.manifest.input.resolved_head = "changed";
    if (kind === "null_comments") e.raw.comments = null;
    expect(() => combineReviewGroups([a], [e], range, hash)).toThrow();
  });
});

it("retains completed findings without granting clean acceptance", () => {
  const e = entry();
  e.raw.comments = [{ content: "unresolved" }];
  e.report.result.status = "findings";
  expect(combineReviewGroups([a], [e], range, hash)).toMatchObject({
    status: "findings",
    covered: 1,
    findings: 1,
  });
});
it("encodes literal route paths instead of treating bracket names as globs", () => {
  expect(literalExclude("apps/cms/(payload)/[[...segments]]/page.tsx")).toBe(
    "apps/cms/(payload)/\\[\\[...segments\\]\\]/page.tsx",
  );
  expect(() => {
    literalExclude("scripts/a,b.mjs");
  }).toThrow("safely");
  expect(() => {
    literalExclude("../outside.mjs");
  }).toThrow("safely");
});
const roots: string[] = [];
afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => rmSync(root, { recursive: true, force: true })),
);
function checkout(items = [a, b]) {
  const root = mkdtempSync(join(tmpdir(), "lantern-review-groups-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(root, ".gitignore"), ".lantern-dev/\n");
  mkdirSync(join(root, "scripts"));
  for (const item of items) {
    mkdirSync(dirname(join(root, item.path)), { recursive: true });
    writeFileSync(join(root, item.path), "export const value = 1;\n");
  }
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  for (const item of items)
    writeFileSync(join(root, item.path), "export const value = 2;\n");
  git("add", ".");
  git("commit", "-qm", "change");
  const actualRange = { base, head: git("rev-parse", "HEAD") },
    actualHash = fingerprint(root);
  const seedDirectory = join(root, ".lantern-dev", "seed");
  mkdirSync(seedDirectory, { recursive: true });
  const seed = join(seedDirectory, "report.json");
  const e = entry(items);
  e.report.range = actualRange;
  e.report.inputSha256 = actualHash;
  e.raw.manifest.input = {
    resolved_base: actualRange.base,
    resolved_head: actualRange.head,
  };
  writeFileSync(seed, JSON.stringify(e.report));
  writeFileSync(join(seedDirectory, "ocr.json"), JSON.stringify(e.raw));
  return { root, seed, items, range: actualRange, hash: actualHash };
}
function fakeRunner(
  f: ReturnType<typeof checkout>,
  calls: string[][],
  fail = false,
) {
  return async (
    name: string,
    command: string,
    args: string[],
    { directory }: { directory: string },
  ) => {
    expect(command).toBe("ocr");
    calls.push(args);
    const output = args[args.indexOf("--output") + 1]!;
    const excluded = args.includes("--exclude")
      ? args[args.indexOf("--exclude") + 1]!.split(",").map((path) =>
          path.replace(/\\([\\*?[\]])/g, "$1"),
        )
      : [];
    if (name.startsWith("preview"))
      writeFileSync(
        output,
        JSON.stringify({
          files: f.items.map((i) => ({
            path: i.path,
            will_review: !excluded.includes(i.path),
          })),
        }),
      );
    else {
      const e = entry(f.items.filter((i) => !excluded.includes(i.path)));
      e.raw.manifest.input = {
        resolved_base: f.range.base,
        resolved_head: f.range.head,
      };
      if (fail) {
        e.raw.status = "partial";
        e.raw.manifest.terminal_state = "partial";
        e.raw.manifest.coverage.completed = [];
      }
      writeFileSync(output, JSON.stringify(e.raw));
    }
    writeFileSync(join(directory, `${name}.log`), "");
    return {
      name,
      exitCode: 0,
      elapsedMs: 1,
      log: join(directory, `${name}.log`),
    };
  };
}
function packetFor(f: ReturnType<typeof checkout>, paths: string[] = []) {
  const payload = {
    version: 1,
    range: f.range,
    paths,
    hunks: [],
    changedSymbols: [],
    testCandidates: [],
    lexicalReferences: [],
    omissions: {},
  };
  return {
    payload,
    sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
  };
}
function packetizeSeed(f: ReturnType<typeof checkout>) {
  const seed = readGroupArtifact(f.root, f.seed);
  const packet = packetFor(f);
  seed.schemaVersion = 2;
  seed.reviewPacket = packet;
  seed.reviewContext = createPacketReviewContext(
    "Requirements stay intact.",
    packet,
  );
  writeFileSync(f.seed, JSON.stringify(seed));
  return { packet, context: seed.reviewContext };
}
function assignPacket(
  artifact: {
    schemaVersion?: number;
    reviewPacket?: ReturnType<typeof packetFor>;
    reviewContext?: unknown;
  },
  packet: ReturnType<typeof packetFor>,
  context?: unknown,
) {
  artifact.schemaVersion = 2;
  artifact.reviewPacket = packet;
  artifact.reviewContext =
    context ?? createPacketReviewContext("Requirements stay intact.", packet);
}
describe("bounded group execution", () => {
  it("refuses a packet-bearing new seed with missing context despite a supplied brief", async () => {
    const f = checkout(),
      calls: string[][] = [];
    packetizeSeed(f);
    const seed = readGroupArtifact(f.root, f.seed);
    delete seed.reviewContext;
    writeFileSync(f.seed, JSON.stringify(seed));
    const briefPath = join(f.root, ".lantern-dev", "replacement.md");
    writeFileSync(briefPath, "Replacement requirements.");

    await expect(
      reviewGroupStep(
        {
          repo: f.root,
          seed: f.seed,
          "background-file": briefPath,
        },
        { runner: fakeRunner(f, calls) },
      ),
    ).rejects.toThrow(
      "New grouped seed is missing its required review context",
    );
    expect(calls).toEqual([]);
  });

  it.each([
    {
      kind: "legacy_previous_acquires_packet",
      expected:
        "Packet-bearing grouped report is incompatible with a legacy seed",
    },
    {
      kind: "new_previous_missing_packet",
      expected: "New grouped report is missing its required review packet",
    },
    {
      kind: "legacy_previous_on_packet_seed",
      expected: "Legacy grouped report cannot satisfy a packet-bearing seed",
    },
    {
      kind: "changed_previous_packet",
      expected: "grouped report review packet differs from seed packet",
    },
    {
      kind: "packet_previous_missing_context",
      expected:
        "Packet-bearing grouped report is missing its required review context",
    },
  ])(
    "refuses incompatible previous grouped report: $kind",
    async ({ kind, expected }) => {
      const f = checkout(),
        calls: string[][] = [];
      let packet: ReturnType<typeof packetFor>;
      let context: { background: string; sha256: string };
      if (kind === "legacy_previous_acquires_packet") {
        packet = packetFor(f);
        context = createPacketReviewContext(
          "Requirements stay intact.",
          packet,
        );
        const seed = readGroupArtifact(f.root, f.seed);
        seed.reviewContext = context;
        writeFileSync(f.seed, JSON.stringify(seed));
      } else {
        ({ packet, context } = packetizeSeed(f));
      }
      const first = await reviewGroupStep(
        { repo: f.root, seed: f.seed, groupSize: 1 },
        { runner: fakeRunner(f, calls) },
      );
      const previous = readGroupArtifact(
        f.root,
        first.reportPath,
      ) as Parameters<typeof assignPacket>[0];
      if (kind === "legacy_previous_acquires_packet") {
        assignPacket(previous, packet!, context);
      } else if (kind === "new_previous_missing_packet") {
        previous.schemaVersion = 2;
        delete previous.reviewPacket;
      } else if (kind === "legacy_previous_on_packet_seed") {
        previous.schemaVersion = 1;
        delete previous.reviewPacket;
      } else if (kind === "changed_previous_packet") {
        const changedPacket = packetFor(f, ["different-path"]);
        assignPacket(
          previous as Parameters<typeof assignPacket>[0],
          changedPacket,
          createPacketReviewContext("Requirements stay intact.", changedPacket),
        );
      } else delete previous.reviewContext;
      writeFileSync(first.reportPath, JSON.stringify(previous));
      calls.length = 0;

      await expect(
        reviewGroupStep(
          { repo: f.root, seed: f.seed, resume: first.reportPath },
          { runner: fakeRunner(f, calls) },
        ),
      ).rejects.toThrow(expected);
      expect(calls.some((args) => !args.includes("--preview"))).toBe(false);
    },
  );

  it.each([
    {
      kind: "packet_seed_legacy_child",
      expected: "Legacy completed group cannot satisfy a packet-bearing seed",
    },
    {
      kind: "legacy_seed_packet_child",
      expected:
        "Packet-bearing completed group is incompatible with a legacy seed",
    },
    {
      kind: "packet_child_missing_context",
      expected:
        "Packet-bearing completed group is missing its required review context",
    },
  ])(
    "refuses incompatible completed group reports: $kind",
    async ({ kind, expected }) => {
      const f = checkout(),
        calls: string[][] = [];
      let packet: ReturnType<typeof packetFor>;
      let context: { background: string; sha256: string };
      if (
        kind === "packet_seed_legacy_child" ||
        kind === "packet_child_missing_context"
      ) {
        ({ packet, context } = packetizeSeed(f));
      } else {
        packet = packetFor(f);
        context = createPacketReviewContext(
          "Requirements stay intact.",
          packet,
        );
        const seed = readGroupArtifact(f.root, f.seed);
        seed.reviewContext = context;
        writeFileSync(f.seed, JSON.stringify(seed));
      }
      const first = await reviewGroupStep(
        { repo: f.root, seed: f.seed, groupSize: 1 },
        { runner: fakeRunner(f, calls) },
      );
      const child = readGroupArtifact(f.root, first.groups[0]!) as Parameters<
        typeof assignPacket
      >[0];
      if (kind === "packet_seed_legacy_child") {
        child.schemaVersion = 1;
        delete child.reviewPacket;
      } else if (kind === "packet_child_missing_context") {
        delete child.reviewContext;
      } else assignPacket(child, packet!, context);
      writeFileSync(first.groups[0]!, JSON.stringify(child));
      calls.length = 0;

      await expect(
        reviewGroupStep(
          { repo: f.root, seed: f.seed, resume: first.reportPath },
          { runner: fakeRunner(f, calls) },
        ),
      ).rejects.toThrow(expected);
      expect(calls.some((args) => !args.includes("--preview"))).toBe(false);
    },
  );

  it.each([
    {
      kind: "packet_seed_legacy_pending",
      expected:
        "Legacy previous group attempt cannot satisfy a packet-bearing seed",
    },
    {
      kind: "legacy_seed_packet_pending",
      expected:
        "Packet-bearing previous group attempt is incompatible with a legacy seed",
    },
    {
      kind: "packet_pending_missing_context",
      expected:
        "Packet-bearing previous group attempt is missing its required review context",
    },
  ])(
    "refuses incompatible pending group attempts: $kind",
    async ({ kind, expected }) => {
      const f = checkout(),
        calls: string[][] = [];
      let packet: ReturnType<typeof packetFor>;
      let context: { background: string; sha256: string };
      if (
        kind === "packet_seed_legacy_pending" ||
        kind === "packet_pending_missing_context"
      ) {
        ({ packet, context } = packetizeSeed(f));
      } else {
        packet = packetFor(f);
        context = createPacketReviewContext(
          "Requirements stay intact.",
          packet,
        );
        const seed = readGroupArtifact(f.root, f.seed);
        seed.reviewContext = context;
        writeFileSync(f.seed, JSON.stringify(seed));
      }
      const failed = await reviewGroupStep(
        { repo: f.root, seed: f.seed, groupSize: 1 },
        { runner: fakeRunner(f, calls, true) },
      );
      const attempt = readGroupArtifact(
        f.root,
        failed.attempts[0]!,
      ) as Parameters<typeof assignPacket>[0];
      if (kind === "packet_seed_legacy_pending") {
        attempt.schemaVersion = 1;
        delete attempt.reviewPacket;
      } else if (kind === "packet_pending_missing_context") {
        delete attempt.reviewContext;
      } else assignPacket(attempt, packet!, context);
      writeFileSync(failed.attempts[0]!, JSON.stringify(attempt));
      calls.length = 0;

      await expect(
        reviewGroupStep(
          { repo: f.root, seed: f.seed, resume: failed.reportPath },
          { runner: fakeRunner(f, calls) },
        ),
      ).rejects.toThrow(expected);
      expect(calls.some((args) => !args.includes("--preview"))).toBe(false);
    },
  );

  it.each([
    {
      kind: "packet_seed_legacy_native",
      expected:
        "Legacy native group attempt cannot satisfy a packet-bearing seed",
    },
    {
      kind: "legacy_seed_packet_native",
      expected:
        "Packet-bearing native group attempt is incompatible with a legacy seed",
    },
    {
      kind: "packet_native_missing_context",
      expected:
        "Packet-bearing native group attempt is missing its required review context",
    },
  ])(
    "rechecks packet compatibility for a native attempt after group preview: $kind",
    async ({ kind, expected }) => {
      const f = checkout(),
        calls: string[][] = [];
      let packet: ReturnType<typeof packetFor>;
      let context: { background: string; sha256: string };
      if (
        kind === "packet_seed_legacy_native" ||
        kind === "packet_native_missing_context"
      ) {
        ({ packet, context } = packetizeSeed(f));
      } else {
        packet = packetFor(f);
        context = createPacketReviewContext(
          "Requirements stay intact.",
          packet,
        );
        const seed = readGroupArtifact(f.root, f.seed);
        seed.reviewContext = context;
        writeFileSync(f.seed, JSON.stringify(seed));
      }
      const first = await reviewGroupStep(
        { repo: f.root, seed: f.seed, groupSize: 1 },
        { runner: fakeRunner(f, calls) },
      );
      calls.length = 0;
      const baseRunner = fakeRunner(f, calls);
      await expect(
        reviewGroupStep(
          { repo: f.root, seed: f.seed, resume: first.reportPath },
          {
            runner: async (
              name: string,
              command: string,
              args: string[],
              options: { directory: string },
            ) => {
              const result = await baseRunner(name, command, args, options);
              if (name === "preview-group") {
                const native = readGroupArtifact(
                  f.root,
                  first.attempts[0]!,
                ) as Parameters<typeof assignPacket>[0];
                if (kind === "packet_seed_legacy_native") {
                  native.schemaVersion = 1;
                  delete native.reviewPacket;
                } else if (kind === "packet_native_missing_context") {
                  delete native.reviewContext;
                } else assignPacket(native, packet!, context);
                writeFileSync(first.attempts[0]!, JSON.stringify(native));
              }
              return result;
            },
          },
        ),
      ).rejects.toThrow(expected);
      expect(calls.every((args) => args.includes("--preview"))).toBe(true);
    },
  );
  it.each(
    (["preview-group", "graph"] as const).flatMap((stage) =>
      (["dirty", "head"] as const).map((mutation) => ({ stage, mutation })),
    ),
  )(
    "retains failed group evidence and skips paid dispatch after %s %s changes",
    async ({
      stage,
      mutation,
    }: {
      stage: "preview-group" | "graph";
      mutation: "dirty" | "head";
    }) => {
      const f = checkout(),
        calls: string[][] = [];
      const changed = () => {
        writeFileSync(
          join(f.root, f.items[0]!.path),
          "export const value = 3;\n",
        );
        if (mutation === "head") {
          execFileSync("git", ["add", f.items[0]!.path], { cwd: f.root });
          execFileSync("git", ["commit", "-qm", "move during readiness"], {
            cwd: f.root,
          });
        }
      };
      const baseRunner = fakeRunner(f, calls);
      const result = await reviewGroupStep(
        { repo: f.root, seed: f.seed },
        {
          runner: async (
            name: string,
            command: string,
            args: string[],
            options: { directory: string },
          ) => {
            const phase = await baseRunner(name, command, args, options);
            if (stage === name) changed();
            return phase;
          },
          graphProbe: async () => {
            if (stage === "graph") changed();
            return { status: "ready" };
          },
        },
      );
      const paidCalls = calls.filter((args) => !args.includes("--preview"));
      expect(paidCalls).toHaveLength(0);
      expect(calls.some((args) => args.includes("--preview"))).toBe(true);
      expect(result.result.status).toBe("failed");
      expect(result.groups).toHaveLength(0);
      expect(result.attempts).toHaveLength(0);
      expect(result.result).toHaveProperty("groupReport");
      expect(readGroupArtifact(f.root, result.reportPath)).toMatchObject({
        groups: [],
        attempts: [],
        result: {
          status: "failed",
          groupReport:
            "groupReport" in result.result
              ? result.result.groupReport
              : undefined,
        },
      });
      const group = readGroupArtifact(
        f.root,
        "groupReport" in result.result ? result.result.groupReport : undefined,
      );
      expect(group).toMatchObject({
        range: f.range,
        inputSha256: f.hash,
        phases: [{ name: "preview-group", exitCode: 0 }],
        result: {
          status: "failed",
          reason: "Checkout changed before grouped OCR review dispatch",
        },
      });
      expect(result.result.status).not.toBe("clean");
    },
  );

  it("resumes after restoring a predispatch refusal without corrupting native attempts", async () => {
    const f = checkout(),
      calls: string[][] = [],
      sourcePath = join(f.root, f.items[0]!.path),
      originalSource = readFileSync(sourcePath, "utf8");
    const first = await reviewGroupStep(
      { repo: f.root, seed: f.seed, groupSize: 1 },
      { runner: fakeRunner(f, calls) },
    );
    expect(first.groups).toHaveLength(1);
    expect(first.attempts).toHaveLength(1);
    const paidBeforeRefusal = calls.filter(
      (args) => !args.includes("--preview"),
    ).length;
    const baseRunner = fakeRunner(f, calls);
    const refused = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: first.reportPath },
      {
        runner: async (
          name: string,
          command: string,
          args: string[],
          options: { directory: string },
        ) => {
          const phase = await baseRunner(name, command, args, options);
          if (name === "preview-group")
            writeFileSync(sourcePath, "export const value = 3;\n");
          return phase;
        },
      },
    );
    expect(refused.result.status).toBe("failed");
    expect(refused.groups).toEqual(first.groups);
    expect(refused.attempts).toEqual(first.attempts);
    expect(calls.filter((args) => !args.includes("--preview"))).toHaveLength(
      paidBeforeRefusal,
    );
    expect(readGroupArtifact(f.root, refused.reportPath)).toMatchObject({
      groups: first.groups,
      attempts: first.attempts,
      result: {
        status: "failed",
        groupReport:
          "groupReport" in refused.result
            ? refused.result.groupReport
            : undefined,
      },
    });
    expect(
      "groupReport" in refused.result ? refused.result.groupReport : undefined,
    ).not.toBe(first.attempts.at(-1));
    writeFileSync(sourcePath, originalSource);
    expect(
      execFileSync("git", ["status", "--porcelain"], {
        cwd: f.root,
        encoding: "utf8",
      }).trim(),
    ).toBe("");

    const recovered = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: refused.reportPath },
      { runner: fakeRunner(f, calls) },
    );
    expect(recovered.result.status).toBe("clean");
    expect(recovered.groups.slice(0, first.groups.length)).toEqual(
      first.groups,
    );
    expect(recovered.attempts.slice(0, first.attempts.length)).toEqual(
      first.attempts,
    );
    expect(recovered.groups).toHaveLength(2);
    expect(recovered.attempts).toHaveLength(2);
    expect(calls.filter((args) => !args.includes("--preview"))).toHaveLength(
      paidBeforeRefusal + 1,
    );
  });

  it("refuses paid dispatch when the shared graph preflight fails", async () => {
    const f = checkout(),
      calls: string[][] = [];
    await expect(
      reviewGroupStep(
        { repo: f.root, seed: f.seed },
        {
          runner: fakeRunner(f, calls),
          graphProbe: async () => {
            throw new Error("graph unavailable");
          },
        },
      ),
    ).rejects.toThrow("graph unavailable");
    expect(calls.every((args) => args.includes("--preview"))).toBe(true);
  });

  it.each([0, 1])(
    "retains late graph loss with OCR exit %i, not clean coverage",
    async (exitCode) => {
      const f = checkout(),
        calls: string[][] = [];
      const good = fakeRunner(f, calls);
      const result = await reviewGroupStep(
        { repo: f.root, seed: f.seed },
        {
          runner: async (
            name: string,
            command: string,
            args: string[],
            options: { directory: string },
          ) => {
            const phase = await good(name, command, args, options);
            if (name === "review")
              writeFileSync(
                phase.log,
                '[ocr] WARNING: failed to start MCP server "lantern_graph": timeout\n',
              );
            return name === "review" ? { ...phase, exitCode } : phase;
          },
        },
      );
      expect(result.result.status).toBe("failed");
      expect(result.groups).toHaveLength(0);
      expect(readGroupArtifact(f.root, result.attempts[0])).toMatchObject({
        result: {
          status: "failed",
          sessionId: "a",
          reason: expect.stringContaining("lost graph access"),
        },
      });
      if (exitCode)
        expect(
          readGroupArtifact(f.root, result.attempts[0]).result.reason,
        ).toMatch(/^OCR process failed \(exit 1\); .*lost graph access/);
    },
  );
  it("inherits the exact seed brief through groups and unchanged native resume", async () => {
    const f = checkout(),
      calls: string[][] = [];
    const first = await reviewGroupStep(
      { repo: f.root, seed: f.seed, groupSize: 1 },
      { runner: fakeRunner(f, calls, true) },
    );
    const second = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: first.reportPath },
      { runner: fakeRunner(f, calls) },
    );
    const reviews = calls.filter((args) => !args.includes("--preview"));
    expect(reviews).toHaveLength(2);
    expect(reviews[1]).toContain("--resume");
    for (const args of reviews)
      expect(args[args.indexOf("--background") + 1]).toBe(
        first.reviewContext.background,
      );
    expect(second.reviewContext).toEqual(first.reviewContext);
    expect(first.reviewContext.background).toContain(
      "Keep app scope and one settlement.",
    );
  });
  it("requires explicit context for a legacy seed before any OCR call", async () => {
    const f = checkout(),
      calls: string[][] = [];
    const seed = readGroupArtifact(f.root, f.seed);
    delete seed.reviewContext;
    writeFileSync(f.seed, JSON.stringify(seed));
    await expect(
      reviewGroupStep(
        { repo: f.root, seed: f.seed },
        { runner: fakeRunner(f, calls) },
      ),
    ).rejects.toThrow("Legacy seed");
    expect(calls).toEqual([]);
    const path = join(f.root, ".lantern-dev", "brief.md");
    writeFileSync(path, "Legacy adoption: scope and accounting.");
    const result = await reviewGroupStep(
      { repo: f.root, seed: f.seed, "background-file": path, groupSize: 1 },
      { runner: fakeRunner(f, calls) },
    );
    expect(result.reviewContext.background).toContain(
      "Legacy adoption: scope and accounting.",
    );
    const resumed = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: result.reportPath },
      { runner: fakeRunner(f, calls) },
    );
    expect(resumed.result).toMatchObject({ status: "clean", covered: 2 });
    expect(resumed.reviewContext).toEqual(result.reviewContext);
    expect(readGroupArtifact(f.root, f.seed)).not.toHaveProperty(
      "reviewContext",
    );
  });
  it.each([
    "seed_digest",
    "supplied_brief",
    "previous_digest",
    "native_brief",
    "completed_brief",
  ])("refuses %s before provider dispatch", async (kind) => {
    const f = checkout(),
      calls: string[][] = [];
    const first = await reviewGroupStep(
      { repo: f.root, seed: f.seed, groupSize: 1 },
      { runner: fakeRunner(f, calls, kind !== "completed_brief") },
    );
    const options = {
      repo: f.root,
      seed: f.seed,
      resume: first.reportPath,
      "background-file": undefined as string | undefined,
    };
    const target =
      kind === "seed_digest"
        ? f.seed
        : kind === "previous_digest"
          ? first.reportPath
          : first.attempts[0];
    if (kind === "supplied_brief") {
      const path = join(f.root, ".lantern-dev", "changed.md");
      writeFileSync(path, "different requirements");
      options["background-file"] = path;
    } else {
      const artifact = readGroupArtifact(f.root, target);
      artifact.reviewContext = kind.endsWith("digest")
        ? { ...artifact.reviewContext, sha256: "tampered" }
        : createReviewContext("different requirements");
      writeFileSync(target!, JSON.stringify(artifact));
    }
    calls.length = 0;
    await expect(
      reviewGroupStep(options, { runner: fakeRunner(f, calls) }),
    ).rejects.toThrow(/context|brief/);
    expect(calls.every((args) => args.includes("--preview"))).toBe(true);
  });
  it("accepts the CLI flag and rejects duplicate or invalid sizes before OCR", () => {
    const script = join(
      import.meta.dirname,
      "..",
      "development-review-groups.mjs",
    );
    const invoke = (...args: string[]) =>
      execFileSync(process.execPath, [script, "--seed", "missing", ...args], {
        stdio: "pipe",
      });
    expect(() => invoke("--group-size", "1")).toThrow("ENOENT");
    expect(() => invoke("--group-size", "3")).toThrow("Use --group-size 1|2");
    expect(() => invoke("--group-size", "1", "--group-size", "2")).toThrow(
      "Duplicate option",
    );
  });
  it("resumes older reports with the two-file default", async () => {
    const c = { item_id: "c", path: "scripts/c.mjs", fingerprint: "diff-c" };
    const f = checkout([a, b, c]),
      calls: string[][] = [];
    const first = await reviewGroupStep(
      { repo: f.root, seed: f.seed },
      { runner: fakeRunner(f, calls) },
    );
    const previous = readGroupArtifact(f.root, first.reportPath);
    delete previous.groupSize;
    writeFileSync(first.reportPath, JSON.stringify(previous));
    const second = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: first.reportPath },
      { runner: fakeRunner(f, calls) },
    );
    expect(second).toMatchObject({
      groupSize: 2,
      result: { status: "clean", covered: 3 },
    });
  });
  it.each([0, 3, 1.5, "01", "no", true])(
    "rejects invalid group size %s before reading evidence or dispatching",
    async (groupSize) => {
      const calls: string[][] = [];
      await expect(
        reviewGroupStep(
          { seed: "missing", groupSize },
          {
            runner: async () => {
              calls.push([]);
              throw new Error("Unexpected review call");
            },
          },
        ),
      ).rejects.toThrow();
      expect(calls).toEqual([]);
    },
  );
  it("retains single-file mode on resume and validates the full union", async () => {
    const f = checkout(),
      calls: string[][] = [];
    const first = await reviewGroupStep(
      { repo: f.root, seed: f.seed, groupSize: "1" },
      { runner: fakeRunner(f, calls) },
    );
    expect(first).toMatchObject({
      groupSize: 1,
      result: { status: "incomplete", covered: 1 },
    });
    const second = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: first.reportPath },
      { runner: fakeRunner(f, calls) },
    );
    expect(second).toMatchObject({
      groupSize: 1,
      result: { status: "clean", covered: 2 },
    });
    expect(
      groupReviewEvidence(f.root, second, f.range, f.hash, {
        preview: () => ({
          files: f.items.map((i) => ({ path: i.path, will_review: true })),
        }),
      }).status,
    ).toBe("clean");
    const reviews = calls.filter((args) => !args.includes("--preview"));
    expect(reviews).toHaveLength(2);
    expect(reviews[0]![reviews[0]!.indexOf("--exclude") + 1]).toBe(b.path);
    expect(reviews[1]![reviews[1]!.indexOf("--exclude") + 1]).toBe(a.path);
  });
  it("splits only the failed group while retaining completed coverage and failure artifacts", async () => {
    const c = { item_id: "c", path: "scripts/c.mjs", fingerprint: "diff-c" };
    const d = { item_id: "d", path: "scripts/d.mjs", fingerprint: "diff-d" };
    const f = checkout([a, b, c, d]),
      calls: string[][] = [];
    const first = await reviewGroupStep(
      { repo: f.root, seed: f.seed },
      { runner: fakeRunner(f, calls) },
    );
    const failed = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: first.reportPath },
      { runner: fakeRunner(f, calls, true) },
    );
    expect(failed.result.status).toBe("failed");
    const failedArtifact = readGroupArtifact(f.root, failed.attempts[1]);
    const split = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: failed.reportPath, groupSize: 1 },
      { runner: fakeRunner(f, calls) },
    );
    expect(split.result).toMatchObject({ status: "incomplete", covered: 3 });
    const done = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: split.reportPath },
      { runner: fakeRunner(f, calls) },
    );
    expect(done.result).toMatchObject({ status: "clean", covered: 4 });
    expect(done.groups[0]).toBe(first.groups[0]);
    expect(done.attempts).toHaveLength(4);
    expect(done.attempts[1]).toBe(failed.attempts[1]);
    expect(readGroupArtifact(f.root, failed.attempts[1])).toEqual(
      failedArtifact,
    );
    const reviews = calls.filter((args) => !args.includes("--preview"));
    expect(reviews).toHaveLength(4);
    expect(reviews[2]).not.toContain("--resume");
    expect(reviews[2]![reviews[2]!.indexOf("--exclude") + 1]).toBe(
      `${a.path},${b.path},${d.path}`,
    );
    expect(reviews[3]![reviews[3]!.indexOf("--exclude") + 1]).toBe(
      `${a.path},${b.path},${c.path}`,
    );
    for (const [index, args] of reviews.entries()) {
      expect(args).not.toContain("--provider");
      expect(args).not.toContain("--model");
      expect(args[args.indexOf("--max-tokens-budget") + 1]).toBe(
        String(5_000_000 - index * 100),
      );
    }
  });
  it("refuses widening an unfinished native group without a provider call", async () => {
    const f = checkout(),
      calls: string[][] = [];
    const failed = await reviewGroupStep(
      { repo: f.root, seed: f.seed, groupSize: 1 },
      { runner: fakeRunner(f, calls, true) },
    );
    calls.length = 0;
    await expect(
      reviewGroupStep(
        { repo: f.root, seed: f.seed, resume: failed.reportPath, groupSize: 2 },
        { runner: fakeRunner(f, calls) },
      ),
    ).rejects.toThrow("Cannot widen");
    expect(calls.every((args) => args.includes("--preview"))).toBe(true);
  });
  it("does not confuse under-selected OCR output with a smaller planned group", async () => {
    const f = checkout(),
      calls: string[][] = [];
    const runner = fakeRunner(f, calls);
    const failed = await reviewGroupStep(
      { repo: f.root, seed: f.seed },
      {
        runner: async (
          name: string,
          command: string,
          args: string[],
          options: { directory: string },
        ) => {
          const phase = await runner(name, command, args, options);
          if (!name.startsWith("preview")) {
            const output = args[args.indexOf("--output") + 1]!;
            const raw = JSON.parse(readFileSync(output, "utf8"));
            raw.manifest.coverage.selected = [
              raw.manifest.coverage.selected[0],
            ];
            raw.manifest.coverage.completed = [
              raw.manifest.coverage.completed[0],
            ];
            writeFileSync(output, JSON.stringify(raw));
          }
          return phase;
        },
      },
    );
    expect(failed.result.status).toBe("failed");
    expect(readGroupArtifact(f.root, failed.attempts[0])).toMatchObject({
      plannedGroupSize: 2,
      result: {
        status: "failed",
        reason: expect.stringContaining("OCR group selection differs"),
      },
    });
    const recovered = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: failed.reportPath },
      { runner },
    );
    expect(recovered.result).toMatchObject({ status: "clean", covered: 2 });
    expect(recovered.attempts).toHaveLength(2);
  });
  it("persists process/output failures without claiming coverage", async () => {
    const f = checkout(),
      calls: string[][] = [];
    const good = fakeRunner(f, calls);
    const result = await reviewGroupStep(
      { repo: f.root, seed: f.seed },
      {
        runner: async (
          name: string,
          command: string,
          args: string[],
          options: { directory: string },
        ) =>
          name.startsWith("preview")
            ? good(name, command, args, options)
            : {
                name,
                exitCode: 1,
                elapsedMs: 1,
                log: join(options.directory, "failed.log"),
              },
      },
    );
    expect(result.result.status).toBe("failed");
    expect(result.groups).toHaveLength(0);
    expect(readGroupArtifact(f.root, result.reportPath)).toMatchObject({
      result: { status: "failed" },
    });
    expect(result.attempts).toHaveLength(1);
  });
  it("dispatches one exact group, then only the remaining group without changing provider/model", async () => {
    const c = { item_id: "c", path: "scripts/c.mjs", fingerprint: "diff-c" };
    const f = checkout([a, b, c]),
      calls: string[][] = [];
    const runner = fakeRunner(f, calls);
    const first = await reviewGroupStep(
      { repo: f.root, seed: f.seed },
      { runner },
    );
    expect(first.result).toMatchObject({ status: "incomplete", covered: 2 });
    const second = await reviewGroupStep(
      { repo: f.root, seed: f.seed, resume: first.reportPath },
      { runner },
    );
    expect(second.result).toMatchObject({ status: "clean", covered: 3 });
    const reviews = calls.filter((x) => !x.includes("--preview"));
    expect(reviews).toHaveLength(2);
    expect(reviews[0]![reviews[0]!.indexOf("--exclude") + 1]).toBe(c.path);
    expect(reviews[1]![reviews[1]!.indexOf("--exclude") + 1]).toBe(
      `${a.path},${b.path}`,
    );
    for (const [index, args] of reviews.entries()) {
      expect(args).not.toContain("--provider");
      expect(args).not.toContain("--model");
      expect(args[args.indexOf("--max-tokens-budget") + 1]).toBe(
        String(5_000_000 - index * 100),
      );
      expect(args[args.indexOf("--timeout") + 1]).toBe("4");
      expect(args[args.indexOf("--concurrency") + 1]).toBe("3");
    }
    expect(
      groupReviewEvidence(f.root, second, f.range, f.hash, {
        preview: () => ({
          files: f.items.map((i) => ({ path: i.path, will_review: true })),
        }),
      }).status,
    ).toBe("clean");
    for (const status of ["findings", "incomplete"]) {
      expect(() =>
        groupReviewEvidence(
          f.root,
          { ...second, result: { ...second.result, status } },
          f.range,
          f.hash,
        ),
      ).toThrow("Grouped review is not clean");
    }
    expect(() =>
      groupReviewEvidence(f.root, second, f.range, f.hash, {
        preview: () => ({ files: [{ path: a.path, will_review: true }] }),
      }),
    ).toThrow("unfiltered preview");
  });
  it.each([1, 2])(
    "resumes the failed unchanged size-%s native group instead of restarting it",
    async (groupSize) => {
      const f = checkout(),
        calls: string[][] = [];
      const first = await reviewGroupStep(
        { repo: f.root, seed: f.seed, groupSize },
        { runner: fakeRunner(f, calls, true) },
      );
      expect(first.result.status).toBe("failed");
      const second = await reviewGroupStep(
        { repo: f.root, seed: f.seed, resume: first.reportPath },
        { runner: fakeRunner(f, calls) },
      );
      expect(second.result.status).toBe(
        groupSize === 1 ? "incomplete" : "clean",
      );
      expect(calls.at(-1)).toContain("--resume");
      expect(calls.at(-1)![calls.at(-1)!.indexOf("--resume") + 1]).toBe("a");
      expect(second.attempts).toHaveLength(2);
    },
  );
  it("refuses dirty source before invoking OCR and refuses artifact escapes", async () => {
    const f = checkout(),
      calls: string[][] = [];
    writeFileSync(join(f.root, a.path), "changed\n");
    await expect(
      reviewGroupStep(
        { repo: f.root, seed: f.seed },
        { runner: fakeRunner(f, calls) },
      ),
    ).rejects.toThrow("unchanged");
    expect(calls).toHaveLength(0);
    expect(() => {
      readGroupArtifact(f.root, join(f.root, a.path));
    }).toThrow("inside this checkout");
  });
});
it.skipIf(process.env.LANTERN_OCR_CONFORMANCE !== "1")(
  "native preview excludes only the exact special-character route",
  () => {
    const first = {
      ...a,
      path: "apps/cms/src/app/(payload)/[[...segments]]/page.tsx",
    };
    const second = { ...b, path: "apps/cms/src/app/(payload)/other/page.tsx" };
    const f = checkout([first, second]);
    const output = join(f.root, ".lantern-dev", "native-preview.json");
    execFileSync("ocr", [
      "review",
      "--repo",
      f.root,
      "--from",
      f.range.base,
      "--to",
      f.range.head,
      "--preview",
      "--format",
      "json",
      "--exclude",
      literalExclude(first.path),
      "--output",
      output,
    ]);
    const preview = readGroupArtifact(f.root, output) as {
      files: { path: string; will_review: boolean }[];
    };
    expect(preview.files.find((x) => x.path === first.path)?.will_review).toBe(
      false,
    );
    expect(preview.files.find((x) => x.path === second.path)?.will_review).toBe(
      true,
    );
  },
);
