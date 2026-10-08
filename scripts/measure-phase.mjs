import { join } from "node:path";
import {
  artifactDirectory,
  fail,
  fingerprint,
  git,
  isMain,
  repositoryRoot,
  runPhase,
  writeReport,
  errorMessage,
} from "./development-lib.mjs";

export async function measurePhase(
  name,
  command,
  args,
  { root = repositoryRoot, runner = runPhase } = {},
) {
  if (!/^[a-z][a-z0-9-]{0,50}$/.test(name))
    throw new Error("Phase name must be a safe lowercase label");
  const directory = artifactDirectory(root, "validation"),
    inputSha256 = fingerprint(root);
  const report = {
    schemaVersion: 1,
    kind: "validation-phase",
    name,
    head: git(root, ["rev-parse", "HEAD"]),
    inputSha256,
    nodeVersion: process.version,
    acceptance: false,
    status: "failed",
  };
  try {
    report.phase = await runner(name, command, args, { root, directory });
    if (!report.phase || !Number.isInteger(report.phase.exitCode))
      throw new Error("Phase runner returned no valid exit outcome");
    report.status = report.phase.exitCode === 0 ? "passed" : "failed";
    if (
      report.status === "passed" &&
      (fingerprint(root) !== inputSha256 ||
        git(root, ["rev-parse", "HEAD"]) !== report.head)
    )
      report.status = "stale";
  } catch (error) {
    report.status = "failed";
    report.error = errorMessage(error);
  }
  const reportPath = join(directory, "report.json");
  writeReport(reportPath, report);
  return { ...report, reportPath };
}
if (isMain(import.meta.url)) {
  try {
    const [name, separator, command, ...args] = process.argv.slice(2);
    if (separator !== "--" || !command)
      throw new Error(
        "node scripts/measure-phase.mjs LABEL -- COMMAND ARGS...",
      );
    const report = await measurePhase(name, command, args);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    process.exitCode = report.status === "passed" ? 0 : 1;
  } catch (error) {
    fail(error);
  }
}
