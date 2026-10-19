import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  createReviewPacket,
  minimumPacketBackgroundLength,
  packetBackground,
  validatePacketContext,
  validateReviewPacket,
} from "../scripts/review-packet.mjs";
import {
  createPacketReviewContext,
  createReviewContext,
} from "../scripts/review-slice.mjs";

test("packet uses exact Git range metadata, hunk locations, test and lexical candidates", () => {
  const fixture = mkdtempSync(join(tmpdir(), "ocr-packet-"));
  const root = join(fixture, "repo");
  mkdirSync(root);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "test"));
    writeFileSync(
      join(root, "src/service.js"),
      "export function processOrder() {\n  return 1;\n}\n",
    );
    writeFileSync(
      join(root, "test/service.test.js"),
      'processOrder();\nconst sentinel = "sentinel:123:raw";\n',
    );
    writeFileSync(
      join(root, "test/service\nextra.test.js"),
      "processOrder();\n",
    );
    writeFileSync(join(root, "old.js"), "export const oldValue = 1;\n");
    writeFileSync(join(root, "ab.js"), "export const ab = 1;\n");
    writeFileSync(join(root, ".processOrder.js"), "export const hidden = 1;\n");
    writeFileSync(join(root, "test/ab.test.js"), "export {};\n");
    writeFileSync(join(root, "test/abacus.test.js"), "export {};\n");
    writeFileSync(join(root, "test/.processOrder.test.js"), "export {};\n");
    writeFileSync(
      join(root, "src/quoted path.ts"),
      "export function quotedThing() {\n  return 1;\n}\n",
    );
    writeFileSync(join(root, ".env.private"), "secret=never-in-packet\n");
    const longPath = join(
      root,
      "a".repeat(200),
      "b".repeat(200),
      "c".repeat(200),
      "long.js",
    );
    mkdirSync(join(longPath, ".."), { recursive: true });
    writeFileSync(longPath, "export const longPathValue = 1;\n");
    writeFileSync(join(root, "target.txt"), "symlink target contents\n");
    symlinkSync("target.txt", join(root, "linked.js"));
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(
      join(root, "src/service.js"),
      "export function processOrder() {\n  return 2;\n}\n",
    );
    rmSync(join(root, "old.js"));
    writeFileSync(join(root, "ab.js"), "export const ab = 2;\n");
    writeFileSync(join(root, ".processOrder.js"), "export const hidden = 2;\n");
    writeFileSync(
      join(root, "src/quoted path.ts"),
      "export function quotedThing() {\n  return 2;\n}\n",
    );
    writeFileSync(join(root, ".env.private"), "secret=changed\n");
    writeFileSync(longPath, "export const longPathValue = 2;\n");
    rmSync(join(root, "linked.js"));
    symlinkSync("missing-target", join(root, "linked.js"));
    git("add", "-A");
    git("commit", "-qm", "change");
    const head = git("rev-parse", "HEAD");
    const packet = createReviewPacket(root, { base, head });
    assert.equal(packet.payload.range.base, base);
    assert.equal(packet.payload.range.head, head);
    assert.ok(packet.payload.paths.includes("src/service.js"));
    assert.ok(
      packet.payload.changedSymbols.some(
        (item) =>
          item.symbol === "processOrder" && item.path === "src/service.js",
      ),
    );
    assert.ok(
      packet.payload.hunks.some(
        (hunk) => hunk.path === "src/service.js" && hunk.line === 2,
      ),
    );
    assert.ok(
      packet.payload.hunks.some(
        (hunk) => hunk.path === "src/quoted path.ts" && hunk.side === "head",
      ),
    );
    assert.ok(
      packet.payload.hunks.some(
        (hunk) =>
          hunk.path === "old.js" && hunk.side === "base" && hunk.line === 1,
      ),
    );
    assert.ok(packet.payload.testCandidates.includes("test/service.test.js"));
    assert.ok(!packet.payload.testCandidates.includes("test/ab.test.js"));
    assert.ok(!packet.payload.testCandidates.includes("test/abacus.test.js"));
    assert.ok(
      !packet.payload.testCandidates.includes("test/.processOrder.test.js"),
    );
    assert.ok(
      packet.payload.lexicalReferences.some(
        (item) =>
          item.path === "test/service.test.js" &&
          item.line === 1 &&
          item.symbol === "processOrder",
      ),
    );
    assert.ok(
      packet.payload.lexicalReferences.some(
        (item) =>
          item.path === "test/service\nextra.test.js" &&
          item.line === 1 &&
          item.symbol === "processOrder",
      ),
    );
    assert.ok(!JSON.stringify(packet).includes("sentinel:123:raw"));
    assert.equal(packet.payload.omissions.unsafeComponents, 1);
    assert.equal(packet.payload.omissions.oversizedPaths, 1);
    assert.equal(packet.payload.omissions.nonRegularTreeEntries, 1);
    assert.ok(!JSON.stringify(packet).includes("secret=never-in-packet"));
    assert.ok(!JSON.stringify(packet).includes("symlink target contents"));
    assert.doesNotThrow(() => validateReviewPacket(packet, { base, head }));
    assert.throws(
      () =>
        validateReviewPacket(
          { ...packet, sha256: "0".repeat(64) },
          { base, head },
        ),
      /altered|stale/,
    );
    assert.throws(
      () => validateReviewPacket(packet, { base, head: base }),
      /altered|stale/,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("packet summary preserves required briefs within the existing context budget", () => {
  const packet = {
    sha256: "a".repeat(64),
    payload: {
      version: 1,
      range: { base: "b".repeat(40), head: "c".repeat(40) },
      paths: Array.from({ length: 80 }, (_, i) => `src/path-${i}.ts`),
      hunks: Array.from({ length: 80 }, (_, i) => ({
        path: `src/path-${i}.ts`,
        line: i + 1,
      })),
      changedSymbols: Array.from({ length: 40 }, (_, i) => ({
        symbol: `symbol${i}`,
        path: `src/path-${i}.ts`,
        label: "changed declaration candidate",
      })),
      testCandidates: Array.from(
        { length: 40 },
        (_, i) => `test/path-${i}.test.ts`,
      ),
      lexicalReferences: Array.from({ length: 40 }, (_, i) => ({
        symbol: `symbol${i}`,
        path: `src/ref-${i}.ts`,
        line: i + 1,
        label: "lexical candidate",
      })),
      omissions: { paths: 0, hunks: 0, tests: 0, lexicalReferences: 0 },
    },
  };
  const brief = "required review instruction ".repeat(120);
  const context = createPacketReviewContext(brief, packet);
  assert.ok(context.background.includes(brief));
  assert.ok(context.background.length <= 8_000);
  assert.ok(context.background.includes(packet.sha256));
  assert.match(packetBackground(packet, 1_000), /packetSha256/);
  assert.doesNotThrow(() => validatePacketContext(packet, context));
  assert.throws(
    () =>
      validatePacketContext(packet, {
        background: `${brief}\n\npacket ${packet.sha256}`,
      }),
    /context/,
  );
  const minimum = minimumPacketBackgroundLength(packet);
  const requiredBackgroundLength = createPacketReviewContext("", packet)
    .background.length;
  const tightBrief = "x".repeat(
    8_000 - requiredBackgroundLength + brief.length,
  );
  assert.ok(
    createPacketReviewContext(tightBrief, packet).background.length <= 8_000,
  );
  const preambleLength = createReviewContext("").background.length;
  const briefAtHeadroomLimit = "x".repeat(
    Math.max(0, 8_000 - preambleLength - 2 - minimum + 1),
  );
  assert.throws(
    () => createPacketReviewContext(briefAtHeadroomLimit, packet),
    /needs at least .* characters of OCR context headroom/,
  );
  assert.throws(
    () => createPacketReviewContext("x".repeat(8_000), packet),
    /combined background exceeds 8000 characters including built-in guidance; supplied brief may contain at most/,
  );
});

test("saved packet payloads retain their digest and exact context prefix bytes", () => {
  const range = { base: "b".repeat(40), head: "c".repeat(40) };
  const payload = {
    version: 1,
    range,
    paths: ["src/service.js"],
    hunks: [{ path: "src/service.js", line: 2 }],
    changedSymbols: [],
    testCandidates: [],
    lexicalReferences: [],
    omissions: {
      unsafeOrSymlinkPaths: 2,
      paths: 0,
      hunks: 0,
      oversizedFiles: 0,
      binaryFiles: 0,
      unknownHunkFiles: 0,
      tests: 0,
      changedSymbols: 0,
      lexicalSymbolsNotSearched: 0,
      lexicalSourcePathsOmittedPerSymbol: 0,
      lexicalReferenceHitsOmittedPerSymbol: 0,
      lexicalReferenceHitsOmittedByPacketLimit: 0,
    },
  };
  const packet = {
    payload,
    sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
  };
  assert.equal(validateReviewPacket(packet, range), packet);
  assert.equal(
    packetBackground(packet),
    `Automatic review context (advisory candidates; verify against source and tests): ${JSON.stringify(
      {
        version: payload.version,
        range: payload.range,
        packetSha256: packet.sha256,
        paths: payload.paths,
        hunks: payload.hunks,
        changedSymbols: payload.changedSymbols,
        testCandidates: payload.testCandidates,
        lexicalReferences: payload.lexicalReferences,
        omissions: payload.omissions,
      },
    )}`,
  );
});

test("large and binary regular blobs keep paths but report unknown hunk omissions", () => {
  const fixture = mkdtempSync(join(tmpdir(), "ocr-packet-bounds-"));
  const root = join(fixture, "repo");
  mkdirSync(root);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    writeFileSync(join(root, "normal.js"), "export const normal = 1;\n");
    writeFileSync(join(root, "large.js"), `large-base:${"a".repeat(300_000)}`);
    writeFileSync(
      join(root, "binary.dat"),
      Buffer.concat([Buffer.from("binary-base:"), Buffer.from([0, 1, 2, 3])]),
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");

    writeFileSync(join(root, "normal.js"), "export const normal = 2;\n");
    writeFileSync(
      join(root, "large.js"),
      `large-head:PRIVATE_LARGE_SENTINEL:${"b".repeat(300_000)}`,
    );
    writeFileSync(
      join(root, "binary.dat"),
      Buffer.concat([
        Buffer.from("PRIVATE_BINARY_SENTINEL:"),
        Buffer.from([0, 4, 5, 6]),
      ]),
    );
    git("add", ".");
    git("commit", "-qm", "change");
    const head = git("rev-parse", "HEAD");
    const packet = createReviewPacket(root, { base, head });

    assert.ok(packet.payload.paths.includes("large.js"));
    assert.ok(packet.payload.paths.includes("binary.dat"));
    assert.ok(packet.payload.hunks.some((hunk) => hunk.path === "normal.js"));
    assert.equal(packet.payload.omissions.oversizedFiles, 1);
    assert.equal(packet.payload.omissions.binaryFiles, 1);
    assert.equal(packet.payload.omissions.unknownHunkFiles, 2);
    assert.ok(!JSON.stringify(packet).includes("PRIVATE_LARGE_SENTINEL"));
    assert.ok(!JSON.stringify(packet).includes("PRIVATE_BINARY_SENTINEL"));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("lexical candidates favor exported symbols and changed source callers over prose noise", () => {
  const fixture = mkdtempSync(join(tmpdir(), "ocr-packet-symbols-"));
  const root = join(fixture, "repo");
  mkdirSync(root);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "user.name", "Fixture");
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, ".serena"));
    writeFileSync(
      join(root, "src/api.mjs"),
      "export function keyHelper() { return 1; }\n",
    );
    writeFileSync(
      join(root, "src/caller.mjs"),
      'import { keyHelper } from "./api.mjs";\nexport function invoke() { return null; }\n',
    );
    writeFileSync(
      join(root, "src/noise.mjs"),
      "export function noise() { return 1; }\n",
    );
    writeFileSync(
      join(root, "src/declarations.mjs"),
      "export const original = true;\n",
    );
    writeFileSync(join(root, "README.md"), "keyHelper result documentation\n");
    writeFileSync(join(root, ".serena/project.yml"), "keyHelper: result\n");
    for (let index = 0; index < 270; index++)
      writeFileSync(
        join(root, `src/batch-${String(index).padStart(3, "0")}.mjs`),
        "export const unrelated = true;\n",
      );
    writeFileSync(
      join(root, "src/zzz-caller.mjs"),
      "export function invoke() { return null; }\n",
    );
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");

    writeFileSync(
      join(root, "src/api.mjs"),
      "export function keyHelper() { return 2; }\n",
    );
    writeFileSync(
      join(root, "src/caller.mjs"),
      'import { keyHelper } from "./api.mjs";\nexport function invoke() { return keyHelper(); }\n',
    );
    writeFileSync(
      join(root, "src/zzz-caller.mjs"),
      'import { keyHelper } from "./api.mjs";\nexport function invokeLate() { return keyHelper(); }\n',
    );
    writeFileSync(
      join(root, "src/noise.mjs"),
      "export function noise() { const result = 2; return result; }\n",
    );
    writeFileSync(
      join(root, "src/declarations.mjs"),
      [
        "export async function actualAsync() { return true; }",
        "  export const actualBinding = true;",
        'const prose = "function symbol\'or"; // class commentOnly',
      ].join("\n") + "\n",
    );
    git("add", ".");
    git("commit", "-qm", "change");
    const head = git("rev-parse", "HEAD");
    const packet = createReviewPacket(root, { base, head });

    assert.ok(
      packet.payload.changedSymbols.some(
        (item) =>
          item.symbol === "keyHelper" &&
          item.path === "src/api.mjs" &&
          item.label === "exported declaration candidate",
      ),
    );
    for (const symbol of ["actualAsync", "actualBinding"])
      assert.ok(
        packet.payload.changedSymbols.some((item) => item.symbol === symbol),
        `expected declaration candidate ${symbol}`,
      );
    assert.ok(
      !packet.payload.changedSymbols.some((item) =>
        ["or", "symbol", "commentOnly"].includes(item.symbol),
      ),
      JSON.stringify(packet.payload.changedSymbols),
    );
    assert.ok(
      packet.payload.lexicalReferences.some(
        (item) => item.symbol === "keyHelper" && item.path === "src/caller.mjs",
      ),
    );
    assert.ok(
      packet.payload.lexicalReferences.some(
        (item) =>
          item.symbol === "keyHelper" && item.path === "src/zzz-caller.mjs",
      ),
      JSON.stringify(packet.payload.lexicalReferences),
    );
    assert.ok(
      packet.payload.lexicalReferences.every(
        (item) =>
          item.path !== "README.md" && item.path !== ".serena/project.yml",
      ),
    );
    assert.ok(
      packet.payload.lexicalReferences.every(
        (item) => item.symbol !== "result",
      ),
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test(
  "packet generation bounds each Git process and the aggregate Git budget",
  { skip: process.platform === "win32" },
  () => {
    const fixture = mkdtempSync(join(tmpdir(), "ocr-packet-timeout-"));
    const root = join(fixture, "repo");
    const bin = join(fixture, "bin");
    mkdirSync(root);
    mkdirSync(bin);
    const git = (...args) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const originalPath = process.env.PATH;
    try {
      git("init", "-q");
      git("config", "user.email", "fixture@example.invalid");
      git("config", "user.name", "Fixture");
      writeFileSync(join(root, "code.js"), "export const value = 1;\n");
      git("add", "code.js");
      git("commit", "-qm", "base");
      const base = git("rev-parse", "HEAD");
      writeFileSync(join(root, "code.js"), "export const value = 2;\n");
      git("add", "code.js");
      git("commit", "-qm", "head");
      const head = git("rev-parse", "HEAD");
      writeFileSync(
        join(bin, "git"),
        "#!/bin/sh\nexec /bin/sleep 20 >/dev/null 2>&1\n",
        { mode: 0o700 },
      );
      process.env.PATH = `${bin}:${originalPath}`;
      const start = Date.now();
      assert.throws(
        () => createReviewPacket(root, { base, head }),
        /bounded read-only time budget/,
      );
      assert.ok(Date.now() - start < 10_000, "hung Git process must be killed");

      process.env.PATH = originalPath;
      let clock = 0;
      assert.throws(
        () =>
          createReviewPacket(
            root,
            { base, head },
            {
              now: () => (clock += 16_000),
            },
          ),
        /exceeded its 30000 ms read-only Git budget/,
      );
    } finally {
      process.env.PATH = originalPath;
      rmSync(fixture, { recursive: true, force: true });
    }
  },
);
