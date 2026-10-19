import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const VERSION = 1;
const MAX_PACKET_CHARS = 5_000;
const MAX_PATHS = 80;
const MAX_HUNKS = 80;
const MAX_REFERENCES = 40;
const MAX_PATH_CHARS = 512;
const MAX_FILE_BYTES_FOR_HUNKS = 256 * 1024;
const MAX_REFERENCES_PER_SYMBOL = 2;

const git = (root, args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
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

function treeModes(root, revision) {
  const entries = git(root, ["ls-tree", "-r", "-l", "-z", revision]).split(
    "\0",
  );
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
    !parts.some((part) => ["config", "configs", ".serena"].includes(part)) &&
    !/^(?:[^/]*\.config\.[^.]+|\.eslintrc(?:\.[^.]+)?)$/i.test(name)
  );
}

function declarationCandidate(text) {
  const functionOrClass = text.match(
    /\b(export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/,
  );
  const exportedBinding = text.match(
    /\bexport\s+(?:default\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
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

export function createReviewPacket(root, range) {
  if (
    !/^[0-9a-f]{40,64}$/i.test(range?.base ?? "") ||
    !/^[0-9a-f]{40,64}$/i.test(range?.head ?? "")
  )
    throw new Error("Review packet requires resolved commit IDs");
  const allChanged = git(root, [
    "diff",
    "--name-only",
    "-z",
    range.base,
    range.head,
  ])
    .split("\0")
    .filter(Boolean);
  const changed = allChanged.filter(
    (path) => safePath(path) && path.length <= MAX_PATH_CHARS,
  );
  const modes = [treeModes(root, range.base), treeModes(root, range.head)];
  const eligible = changed.filter((path) =>
    modes.every((tree) => isRegularTreeEntry(tree.get(path))),
  );
  const omittedUnsafe = allChanged.length - eligible.length;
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
    const numstat = git(root, [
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
    ]);
    if (numstat.startsWith("-\t-\t")) {
      binaryFiles++;
      unknownHunkFiles++;
      continue;
    }
    const diff = git(root, [
      "--literal-pathspecs",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--unified=0",
      range.base,
      range.head,
      "--",
      path,
    ]);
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
  const selectedSymbols = orderedSymbols.slice(0, 40);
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
  const matchingTests = tracked.filter(
    (path) =>
      /(^|\/)(test|tests|__tests__)(\/|$)|\.(test|spec)\.[^.]+$/.test(path) &&
      paths.some((changedPath) =>
        path.includes(changedPath.split("/").at(-1).split(".")[0]),
      ),
  );
  const candidateTests = matchingTests.slice(0, MAX_REFERENCES);
  let searchedSymbols = 0;
  let referenceHitsOmittedPerSymbol = 0;
  for (const [symbol, definitionPaths] of [...symbolsByName.entries()].slice(
    0,
    20,
  )) {
    searchedSymbols++;
    let hits = "";
    try {
      hits = git(root, [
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
        ...tracked,
      ]);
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
        !tracked.includes(path) ||
        !Number.isSafeInteger(line) ||
        !isCodePath(path) ||
        definitionPaths.has(path)
      )
        continue;
      const symbolReferenceCount = references.filter(
        (item) => item.symbol === symbol,
      ).length;
      if (
        symbolReferenceCount < MAX_REFERENCES_PER_SYMBOL &&
        references.length < MAX_REFERENCES
      )
        references.push({ symbol, path, line, label: "lexical candidate" });
      else referenceHitsOmittedPerSymbol++;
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
      unsafeOrSymlinkPaths: omittedUnsafe,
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
      lexicalReferenceHitsOmittedPerSymbol: referenceHitsOmittedPerSymbol,
      lexicalReferenceHitsOmittedByPacketLimit: 0,
    },
  };
  let serialized = JSON.stringify(payload);
  for (const floor of [5, 0]) {
    for (const [field, omission] of [
      ["lexicalReferences", "lexicalReferences"],
      ["testCandidates", "tests"],
      ["hunks", "hunks"],
      ["paths", "paths"],
    ]) {
      while (
        serialized.length > MAX_PACKET_CHARS &&
        payload[field].length > floor
      ) {
        payload[field].pop();
        if (field === "lexicalReferences")
          payload.omissions.lexicalReferenceHitsOmittedByPacketLimit++;
        else payload.omissions[omission]++;
        serialized = JSON.stringify(payload);
      }
    }
  }
  const principalFloor = Math.min(8, principalSymbols.length);
  for (const floor of [principalFloor, 0]) {
    while (
      serialized.length > MAX_PACKET_CHARS &&
      payload.changedSymbols.length > floor
    ) {
      payload.changedSymbols.pop();
      payload.omissions.changedSymbols++;
      serialized = JSON.stringify(payload);
    }
  }
  if (serialized.length > MAX_PACKET_CHARS)
    throw new Error("Review packet metadata exceeds its bounded size");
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
  if (
    typeof context?.background !== "string" ||
    !context.background.includes(packet.sha256)
  )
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
  const prefix =
    "Automatic review context (advisory candidates; verify against source and tests): ";
  const serialized = () => `${prefix}${JSON.stringify(summary)}`;
  const trim = (floor) => {
    for (const [field, omission] of [
      ["lexicalReferences", "lexicalReferenceHitsOmittedByContextLimit"],
      ["changedSymbols", "changedSymbols"],
      ["testCandidates", "tests"],
      ["hunks", "hunks"],
      ["paths", "paths"],
    ]) {
      while (serialized().length > maxChars && summary[field].length > floor) {
        summary[field].pop();
        summary.omissions[omission] = (summary.omissions[omission] ?? 0) + 1;
      }
    }
  };
  trim(5);
  if (serialized().length > maxChars) trim(0);
  if (serialized().length > maxChars)
    throw new Error(
      "Review packet summary cannot fit beside the required brief",
    );
  return serialized();
}
