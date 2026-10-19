import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const VERSION = 1;
const MAX_PACKET_CHARS = 5_000;
const MAX_PATHS = 80;
const MAX_HUNKS = 80;
const MAX_REFERENCES = 40;
const MAX_PATH_CHARS = 512;
const MAX_FILE_BYTES_FOR_HUNKS = 256 * 1024;
const MAX_REFERENCES_PER_SYMBOL = 2;
const MAX_GREP_SOURCE_PATHS = 8_192;
const MAX_GREP_PATHS_PER_BATCH = 256;
const MAX_GREP_PATH_BYTES_PER_BATCH = 32 * 1024;
const MAX_SEARCHED_SYMBOLS = 20;
const MAX_SELECTED_SYMBOLS = 40;
const MAX_GIT_CALL_MS = 5_000;
const MAX_PACKET_GIT_MS = 30_000;
export const REVIEW_CONTEXT_PREFIX =
  "Automatic review context (advisory candidates; verify against source and tests): ";

const git = (root, args, deadline, now) => {
  const remaining = deadline - now();
  if (remaining <= 0)
    throw new Error(
      "Review packet generation exceeded its 30000 ms read-only Git budget",
    );
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: Math.min(MAX_GIT_CALL_MS, remaining),
    killSignal: "SIGKILL",
  });
  if (result.error?.code === "ETIMEDOUT")
    throw new Error(
      "Review packet Git command exceeded its bounded read-only time budget",
    );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(
      result.stderr || `git exited with status ${result.status}`,
    );
    error.status = result.status;
    throw error;
  }
  return result.stdout;
};
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function trimFields({ getLength, limit, fields, floor }) {
  for (const { items, onOmit } of fields) {
    while (getLength() > limit && items.length > floor) {
      items.pop();
      onOmit();
    }
  }
}
const incrementOmission = (omissions, field) => {
  omissions[field] = (omissions[field] ?? 0) + 1;
};
const safePath = (path) =>
  !path.startsWith("/") &&
  !path.split("/").some((part) => !part || part === "." || part === "..") &&
  !path
    .split("/")
    .some(
      (part) =>
        part === ".git" ||
        part === "node_modules" ||
        part === "dist" ||
        part.startsWith(".env"),
    );

function treeModes(root, revision, deadline, now) {
  const entries = git(
    root,
    ["ls-tree", "-r", "-l", "-z", revision],
    deadline,
    now,
  ).split("\0");
  return new Map(
    entries.filter(Boolean).map((entry) => {
      const tab = entry.indexOf("\t");
      const [mode, , , size] = entry.slice(0, tab).trim().split(/\s+/);
      return [
        entry.slice(tab + 1),
        { mode, size: size === "-" ? null : Number(size) },
      ];
    }),
  );
}

function isRegularTreeEntry(entry) {
  return !entry || ["100644", "100755"].includes(entry.mode);
}

function isCodePath(path) {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  return (
    /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|rb|php|cs|c|cc|cpp|h|hpp|sh)$/i.test(
      name,
    ) &&
    !parts.some((part) =>
      ["config", "configs", "docs", "documentation", ".serena"].includes(part),
    ) &&
    !/^(?:[^/]*\.config\.[^.]+|\.eslintrc(?:\.[^.]+)?)$/i.test(name)
  );
}

function* pathspecBatches(paths) {
  let batch = [];
  let bytes = 0;
  for (const path of paths) {
    const pathBytes = Buffer.byteLength(path) + 1;
    if (
      batch.length > 0 &&
      (batch.length >= MAX_GREP_PATHS_PER_BATCH ||
        bytes + pathBytes > MAX_GREP_PATH_BYTES_PER_BATCH)
    ) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(path);
    bytes += pathBytes;
  }
  if (batch.length > 0) yield batch;
}

function changedTestStem(path) {
  const basename = path.split("/").at(-1) ?? "";
  if (!basename || basename.startsWith(".")) return null;
  const dot = basename.lastIndexOf(".");
  const stem = (dot > 0 ? basename.slice(0, dot) : basename).toLowerCase();
  return stem.length >= 3 ? stem : null;
}

function matchesTestStem(path, stem) {
  if (!stem) return false;
  const basename = (path.split("/").at(-1) ?? "").toLowerCase();
  return (
    basename === stem ||
    basename.startsWith(`${stem}.`) ||
    basename.startsWith(`${stem}-`)
  );
}

function declarationCandidate(text) {
  const declaration = text.replace(/^[+-]/, "");
  const functionOrClass = declaration.match(
    /^\s*(?:(export)\s+(?:default\s+)?)?(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)\b/,
  );
  const exportedBinding = declaration.match(
    /^\s*export\s+(?:default\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/,
  );
  if (functionOrClass)
    return {
      symbol: functionOrClass[2],
      label: functionOrClass[1]
        ? "exported declaration candidate"
        : "function or class declaration candidate",
    };
  if (exportedBinding)
    return {
      symbol: exportedBinding[1],
      label: "exported declaration candidate",
    };
  return null;
}

export function createReviewPacket(
  root,
  range,
  { now = () => performance.now() } = {},
) {
  if (
    !/^[0-9a-f]{40,64}$/i.test(range?.base ?? "") ||
    !/^[0-9a-f]{40,64}$/i.test(range?.head ?? "")
  )
    throw new Error("Review packet requires resolved commit IDs");
  const deadline = now() + MAX_PACKET_GIT_MS;
  const allChanged = git(
    root,
    ["diff", "--name-only", "-z", range.base, range.head],
    deadline,
    now,
  )
    .split("\0")
    .filter(Boolean);
  const safePaths = allChanged.filter(safePath);
  const boundedPaths = safePaths.filter(
    (path) => path.length <= MAX_PATH_CHARS,
  );
  const modes = [
    treeModes(root, range.base, deadline, now),
    treeModes(root, range.head, deadline, now),
  ];
  const eligible = boundedPaths.filter((path) =>
    modes.every((tree) => isRegularTreeEntry(tree.get(path))),
  );
  const omittedUnsafeComponents = allChanged.length - safePaths.length;
  const omittedOversizedPaths = safePaths.length - boundedPaths.length;
  const omittedNonRegularTreeEntries = boundedPaths.length - eligible.length;
  const paths = eligible.slice(0, MAX_PATHS);
  const omittedPaths = eligible.length - paths.length;
  const hunks = [];
  let omittedHunks = 0;
  let oversizedFiles = 0;
  let binaryFiles = 0;
  let unknownHunkFiles = 0;
  const symbols = new Map();
  const addSymbol = (path, candidate) => {
    if (!candidate) return;
    const key = `${path}:${candidate.symbol}`;
    const current = symbols.get(key);
    if (
      !current ||
      (candidate.label === "exported declaration candidate" &&
        current.label !== candidate.label)
    )
      symbols.set(key, { ...candidate, path });
  };
  for (const path of paths) {
    const blobSizes = modes
      .map((tree) => tree.get(path)?.size)
      .filter((size) => size !== undefined && size !== null);
    if (blobSizes.some((size) => size > MAX_FILE_BYTES_FOR_HUNKS)) {
      oversizedFiles++;
      unknownHunkFiles++;
      continue;
    }
    const numstat = git(
      root,
      [
        "--literal-pathspecs",
        "diff",
        "--numstat",
        "-z",
        "--no-ext-diff",
        "--no-textconv",
        range.base,
        range.head,
        "--",
        path,
      ],
      deadline,
      now,
    );
    if (numstat.startsWith("-\t-\t")) {
      binaryFiles++;
      unknownHunkFiles++;
      continue;
    }
    const diff = git(
      root,
      [
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--unified=0",
        range.base,
        range.head,
        "--",
        path,
      ],
      deadline,
      now,
    );
    for (const line of diff.split("\n")) {
      if (line.startsWith("@@")) {
        const location = line.match(
          /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/,
        );
        if (location) {
          const oldLine = Number(location[1]);
          const oldCount = Number(location[2] ?? 1);
          const newLine = Number(location[3]);
          const newCount = Number(location[4] ?? 1);
          if (hunks.length < MAX_HUNKS)
            hunks.push({
              path,
              side: newCount === 0 ? "base" : "head",
              line: newCount === 0 ? oldLine : newLine,
              oldLine,
              oldCount,
              newLine,
              newCount,
            });
          else omittedHunks++;
        }
        const context = line.slice(line.lastIndexOf("@@") + 2).trim();
        addSymbol(path, declarationCandidate(context));
      } else if (
        (line.startsWith("+") || line.startsWith("-")) &&
        !line.startsWith("+++ ") &&
        !line.startsWith("--- ")
      ) {
        addSymbol(path, declarationCandidate(line));
      }
    }
  }
  const allSymbols = [...symbols.values()];
  const principalSymbols = [];
  const principalPaths = new Set();
  for (const candidate of allSymbols) {
    if (
      candidate.label === "exported declaration candidate" &&
      !principalPaths.has(candidate.path)
    ) {
      principalSymbols.push(candidate);
      principalPaths.add(candidate.path);
    }
  }
  const orderedSymbols = [
    ...principalSymbols,
    ...allSymbols.filter((candidate) => !principalSymbols.includes(candidate)),
  ];
  const selectedSymbols = orderedSymbols.slice(0, MAX_SELECTED_SYMBOLS);
  const symbolsByName = new Map();
  for (const candidate of orderedSymbols) {
    const pathsForSymbol = symbolsByName.get(candidate.symbol) ?? new Set();
    pathsForSymbol.add(candidate.path);
    symbolsByName.set(candidate.symbol, pathsForSymbol);
  }
  const references = [];
  const tracked = [...modes[1].entries()]
    .filter(([path, entry]) => safePath(path) && isRegularTreeEntry(entry))
    .map(([path]) => path);
  const trackedSet = new Set(tracked);
  const matchingTests = tracked.filter(
    (path) =>
      /(^|\/)(test|tests|__tests__)(\/|$)|\.(test|spec)\.[^.]+$/.test(path) &&
      paths.some((changedPath) =>
        matchesTestStem(path, changedTestStem(changedPath)),
      ),
  );
  const candidateTests = matchingTests.slice(0, MAX_REFERENCES);
  const allSourcePaths = tracked.filter(isCodePath);
  const sourcePaths = allSourcePaths.filter(
    (path) => Buffer.byteLength(path) + 1 <= MAX_GREP_PATH_BYTES_PER_BATCH,
  );
  const searchPaths = sourcePaths.slice(0, MAX_GREP_SOURCE_PATHS);
  let searchedSymbols = 0;
  let referenceHitsOmittedPerSymbol = 0;
  const referenceCounts = new Map();
  const referencePaths = new Map();
  for (const [symbol, definitionPaths] of [...symbolsByName.entries()].slice(
    0,
    MAX_SEARCHED_SYMBOLS,
  )) {
    searchedSymbols++;
    for (const pathBatch of pathspecBatches(searchPaths)) {
      let hits = "";
      try {
        hits = git(
          root,
          [
            "--literal-pathspecs",
            "grep",
            "-n",
            "-z",
            "-I",
            "-F",
            "-w",
            "-e",
            symbol,
            range.head,
            "--",
            ...pathBatch,
          ],
          deadline,
          now,
        );
      } catch (error) {
        if (error.status !== 1) throw error;
      }
      let cursor = 0;
      while (cursor < hits.length) {
        const pathEnd = hits.indexOf("\0", cursor);
        const lineEnd = pathEnd < 0 ? -1 : hits.indexOf("\0", pathEnd + 1);
        if (pathEnd < 0 || lineEnd < 0) break;
        const recordEnd = hits.indexOf("\n", lineEnd + 1);
        const pathRef = hits.slice(cursor, pathEnd);
        const separator = pathRef.indexOf(":");
        const path = separator < 0 ? "" : pathRef.slice(separator + 1);
        const line = Number(hits.slice(pathEnd + 1, lineEnd));
        cursor = recordEnd < 0 ? hits.length : recordEnd + 1;
        if (
          !path ||
          !trackedSet.has(path) ||
          !Number.isSafeInteger(line) ||
          !isCodePath(path) ||
          definitionPaths.has(path)
        )
          continue;
        const symbolReferenceCount = referenceCounts.get(symbol) ?? 0;
        const symbolPaths = referencePaths.get(symbol) ?? new Set();
        if (symbolPaths.has(path)) {
          referenceHitsOmittedPerSymbol++;
          continue;
        }
        if (
          symbolReferenceCount < MAX_REFERENCES_PER_SYMBOL &&
          references.length < MAX_REFERENCES
        ) {
          references.push({ symbol, path, line, label: "lexical candidate" });
          referenceCounts.set(symbol, symbolReferenceCount + 1);
          symbolPaths.add(path);
          referencePaths.set(symbol, symbolPaths);
        } else referenceHitsOmittedPerSymbol++;
      }
    }
  }
  const payload = {
    version: VERSION,
    range: { base: range.base, head: range.head },
    paths,
    hunks,
    changedSymbols: selectedSymbols,
    testCandidates: candidateTests,
    lexicalReferences: references,
    omissions: {
      unsafeComponents: omittedUnsafeComponents,
      oversizedPaths: omittedOversizedPaths,
      nonRegularTreeEntries: omittedNonRegularTreeEntries,
      paths: omittedPaths,
      hunks: omittedHunks,
      oversizedFiles,
      binaryFiles,
      unknownHunkFiles,
      tests: matchingTests.length - candidateTests.length,
      changedSymbols: Math.max(0, allSymbols.length - selectedSymbols.length),
      lexicalSymbolsNotSearched: Math.max(
        0,
        symbolsByName.size - searchedSymbols,
      ),
      lexicalSourcePathsOmittedPerSymbol: Math.max(
        0,
        allSourcePaths.length - searchPaths.length,
      ),
      lexicalReferenceHitsOmittedPerSymbol: referenceHitsOmittedPerSymbol,
      lexicalReferenceHitsOmittedByPacketLimit: 0,
    },
  };
  let serialized = JSON.stringify(payload);
  // Packet storage prioritizes independent source metadata; context has its own
  // priorities because it must fit beside the user's unchanged review brief.
  for (const floor of [5, 0]) {
    trimFields({
      getLength: () => (serialized = JSON.stringify(payload)).length,
      limit: MAX_PACKET_CHARS,
      floor,
      fields: [
        {
          items: payload.lexicalReferences,
          onOmit: () =>
            payload.omissions.lexicalReferenceHitsOmittedByPacketLimit++,
        },
        {
          items: payload.testCandidates,
          onOmit: () => payload.omissions.tests++,
        },
        { items: payload.hunks, onOmit: () => payload.omissions.hunks++ },
        { items: payload.paths, onOmit: () => payload.omissions.paths++ },
      ],
    });
  }
  const principalFloor = Math.min(8, principalSymbols.length);
  for (const floor of [principalFloor, 0]) {
    trimFields({
      getLength: () => (serialized = JSON.stringify(payload)).length,
      limit: MAX_PACKET_CHARS,
      floor,
      fields: [
        {
          items: payload.changedSymbols,
          onOmit: () => payload.omissions.changedSymbols++,
        },
      ],
    });
  }
  if (serialized.length > MAX_PACKET_CHARS)
    throw new Error("Review packet metadata exceeds its bounded size");
  if (now() >= deadline)
    throw new Error(
      "Review packet generation exceeded its 30000 ms read-only Git budget",
    );
  return { payload, sha256: digest(payload) };
}

export function validateReviewPacket(value, range) {
  if (
    value?.payload?.version !== VERSION ||
    value.payload.range?.base !== range.base ||
    value.payload.range?.head !== range.head ||
    digest(value.payload) !== value.sha256 ||
    JSON.stringify(value.payload).length > MAX_PACKET_CHARS
  )
    throw new Error("Review packet is missing, altered, oversized or stale");
  return value;
}

export function validatePacketContext(packet, context) {
  const marker = `\n\n${REVIEW_CONTEXT_PREFIX}`;
  const background = context?.background;
  const markerAt =
    typeof background === "string" ? background.lastIndexOf(marker) : -1;
  const summary = markerAt < 0 ? "" : background.slice(markerAt + 2);
  let canonical;
  try {
    canonical =
      Boolean(summary) && packetBackground(packet, summary.length) === summary;
  } catch {
    canonical = false;
  }
  if (!canonical)
    throw new Error("Review packet does not match the recorded review context");
  return context;
}

export function packetBackground(packet, maxChars = 5_000) {
  const summary = {
    version: packet.payload.version,
    range: packet.payload.range,
    packetSha256: packet.sha256,
    paths: [...packet.payload.paths],
    hunks: [...packet.payload.hunks],
    changedSymbols: [...packet.payload.changedSymbols],
    testCandidates: [...packet.payload.testCandidates],
    lexicalReferences: [...packet.payload.lexicalReferences],
    omissions: { ...packet.payload.omissions },
  };
  const serialized = () => `${REVIEW_CONTEXT_PREFIX}${JSON.stringify(summary)}`;
  const trim = (floor) => {
    // This is intentionally derived from the saved payload and uses separate
    // context priorities; it must not mutate or regenerate packet metadata.
    trimFields({
      getLength: () => serialized().length,
      limit: maxChars,
      floor,
      fields: [
        {
          items: summary.lexicalReferences,
          onOmit: () => {
            summary.omissions.lexicalReferenceHitsOmittedByContextLimit =
              (summary.omissions.lexicalReferenceHitsOmittedByContextLimit ??
                0) + 1;
          },
        },
        {
          items: summary.changedSymbols,
          onOmit: () => incrementOmission(summary.omissions, "changedSymbols"),
        },
        {
          items: summary.testCandidates,
          onOmit: () => incrementOmission(summary.omissions, "tests"),
        },
        {
          items: summary.hunks,
          onOmit: () => incrementOmission(summary.omissions, "hunks"),
        },
        {
          items: summary.paths,
          onOmit: () => incrementOmission(summary.omissions, "paths"),
        },
      ],
    });
  };
  trim(5);
  if (serialized().length > maxChars) trim(0);
  if (serialized().length > maxChars)
    throw new Error(
      "Review packet summary cannot fit beside the required brief",
    );
  return serialized();
}

export function minimumPacketBackgroundLength(packet) {
  let low = 0;
  let high = MAX_PACKET_CHARS;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    try {
      packetBackground(packet, middle);
      high = middle;
    } catch {
      low = middle + 1;
    }
  }
  packetBackground(packet, low);
  return low;
}
