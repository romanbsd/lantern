import { execFileSync } from "node:child_process";
import {
  graphReadiness,
  requireGraphReadiness,
  assertReviewGraphAvailable,
} from "./development-graph-readiness.mjs";
import { repositoryRoot } from "./development-lib.mjs";

import { useArtifactDirectory } from "../skills/opencodereview/scripts/review-lib.mjs";
const localRuntimeDiagnosis =
  "Cannot verify the local OCR runtime; run `ocr --version` and follow docs/ocr-local-repair.md before review dispatch";
const unsupportedStockRuntime =
  "Stock OCR v1.13.0 and v1.13.1 lack the required reasoning replay repair; follow docs/ocr-local-repair.md before review dispatch";

/**
 * @typedef {(name: string, command: string, args: string[], options: {
 *   root: string, directory: string, env: NodeJS.ProcessEnv
 * }) => Promise<{name: string, exitCode: number, elapsedMs: number, log: string, timedOut?: boolean, aborted?: boolean}>} ReviewRunner
 * @typedef {{
 *   root?: string,
 *   repo?: string,
 *   runner?: ReviewRunner,
 *   nativeReviewSlot?: typeof import("../skills/opencodereview/scripts/native-review-slot.mjs").noNativeReviewSlotForAllowanceTests,
 *   graphProbe?: (input: {root: string}) => Promise<{status: string}>,
 *   assertGraph?: (phase: {log: string}) => void | Promise<void>,
 *   versionProbe?: (input: {root: string}) => string | Promise<string>
 * }} LanternReviewDependencies
 */

function probeOcrVersion({ root }) {
  return execFileSync("ocr", ["--version"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 4096,
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5000,
  });
}

function assertOcrRuntimeVersion(output) {
  if (typeof output !== "string") throw new Error(localRuntimeDiagnosis);
  const firstLine = output.trim().split(/\r?\n/, 1)[0];
  const match = firstLine?.match(
    /^open-code-review v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?) \(([^()\r\n]+)\)(?: [^\r\n]+)?$/,
  );
  if (!match) throw new Error(localRuntimeDiagnosis);

  const version = match[1];
  const baseVersion = version.split(/[+-]/, 1)[0];
  if (baseVersion !== "1.13.0" && baseVersion !== "1.13.1") return;

  const build = version.includes("+")
    ? version.slice(version.indexOf("+") + 1)
    : "";
  if (/^lantern\.\d+$/.test(build) || build === "pr1747-eval") return;
  throw new Error(unsupportedStockRuntime);
}

async function assertOcrRuntime(root, versionProbe) {
  let output;
  try {
    output = await versionProbe({ root });
  } catch {
    throw new Error(localRuntimeDiagnosis);
  }
  assertOcrRuntimeVersion(output);
}

/**
 * Lantern always validates graph readiness and review logs. Tests may inject
 * version and graph probe transports, but cannot override runtime or graph
 * validation, or assertGraph.
 * @param {string} root
 * @param {LanternReviewDependencies} dependencies
 */
export function reviewDependencies(root = repositoryRoot, dependencies = {}) {
  useArtifactDirectory(root, ".lantern-dev");
  return {
    ...dependencies,
    root,
    graphProbe: async ({ root: target }) => {
      await assertOcrRuntime(
        target,
        dependencies.versionProbe ?? probeOcrVersion,
      );
      return requireGraphReadiness(
        target,
        dependencies.graphProbe ?? graphReadiness,
      );
    },
    assertGraph: assertReviewGraphAvailable,
  };
}
