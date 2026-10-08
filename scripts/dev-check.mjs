import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  artifactDirectory,
  changedFiles,
  fail,
  fingerprint,
  git,
  isMain,
  repositoryRoot,
  resolveRange,
  runPhase,
  writeReport,
  errorMessage,
} from "./development-lib.mjs";
import { affectedPackages, workspacePackages } from "./slice-context.mjs";

export function planChecks(root, files, packages, tests = []) {
  const existing = files.filter((file) => existsSync(join(root, file)));
  const format = existing.filter((file) =>
    /\.(?:[cm]?js|tsx?|json|ya?ml|md|css|scss)$/.test(file),
  );
  const lint = existing.filter(
    (file) =>
      /\.(?:[cm]?js|tsx?)$/.test(file) &&
      !file.startsWith("apps/cms/") &&
      (!file.endsWith(".mjs") ||
        /scripts\/(development-|dev-check|review-slice|slice-context|measure-phase|benchmark-vitest|configure-development-tools)/.test(
          file,
        )),
  );
  const affected = affectedPackages(packages, files);
  const filters = affected
    .filter((pkg) => pkg.scripts.typecheck)
    .map((pkg) => `--filter=${pkg.name}`);
  return [
    {
      name: "generated",
      command: "node",
      args: ["packages/company-model/scripts/generate.mjs", "--check"],
    },
    ...(format.length
      ? [
          {
            name: "format",
            command: "./node_modules/.bin/prettier",
            args: ["--check", ...format],
          },
        ]
      : []),
    ...(lint.length
      ? [
          {
            name: "lint",
            command: "./node_modules/.bin/eslint",
            args: [
              "--cache",
              "--cache-location",
              ".lantern-dev/eslint",
              ...lint,
            ],
          },
        ]
      : []),
    ...(filters.length
      ? [
          {
            name: "workspace",
            command: "./node_modules/.bin/turbo",
            args: [
              "run",
              "typecheck",
              ...filters,
              "--cache=local:rw",
              "--output-logs=errors-only",
            ],
          },
        ]
      : []),
    ...(tests.length
      ? [
          {
            name: "focused",
            command: "./node_modules/.bin/vitest",
            args: ["run", ...tests, "--maxWorkers=2"],
          },
        ]
      : existing.some((file) => /\.[cm]?[jt]sx?$/.test(file))
        ? [
            {
              name: "related",
              command: "./node_modules/.bin/vitest",
              args: [
                "related",
                ...existing.filter((file) => /\.[cm]?[jt]sx?$/.test(file)),
                "--run",
                "--maxWorkers=2",
                "--passWithNoTests",
              ],
            },
          ]
        : []),
  ];
}
export async function devCheck(
  options,
  { root = repositoryRoot, runner = runPhase } = {},
) {
  const range = resolveRange(root, options.from);
  const inputSha256 = fingerprint(root),
    directory = artifactDirectory(root, "check");
  const report = {
    schemaVersion: 1,
    kind: "development-check",
    range,
    inputSha256,
    nodeVersion: process.version,
    acceptance: false,
    status: "running",
    phases: [],
  };
  try {
    for (const phase of planChecks(
      root,
      changedFiles(root, range),
      workspacePackages(root),
      options.tests,
    )) {
      const result = await runner(phase.name, phase.command, phase.args, {
        root,
        directory,
        env: {
          ...process.env,
          LANTERN_TASK_RUNTIME: `${process.version}:${process.platform}:${process.arch}`,
        },
      });
      report.phases.push(result);
      if (result.exitCode) {
        report.status = "failed";
        break;
      }
    }
    if (report.status === "running") report.status = "passed";
    if (
      report.status === "passed" &&
      (fingerprint(root) !== inputSha256 ||
        git(root, ["rev-parse", "HEAD"]) !== range.head)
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
  if (process.argv.includes("--help"))
    process.stdout.write(
      "node scripts/dev-check.mjs --from BASE [--test TEST_FILE]...\nMeasured focused iteration checks only; never final slice acceptance.\n",
    );
  else {
    try {
      const args = process.argv.slice(2),
        options = { tests: [] };
      for (let i = 0; i < args.length; i++) {
        const flag = args[i],
          value = args[++i];
        if (
          !value ||
          value.startsWith("-") ||
          !["--from", "--test"].includes(flag)
        )
          throw new Error("Use --from BASE and optional --test TEST_FILE");
        if (flag === "--from") options.from = value;
        else {
          if (
            !/^(packages|apps|scripts)\/.*\.test\.tsx?$/.test(value) ||
            !existsSync(join(repositoryRoot, value)) ||
            value.split("/").includes("..")
          )
            throw new Error(
              "--test must name an existing repository test file",
            );
          options.tests.push(value);
        }
      }
      if (!options.from) throw new Error("--from BASE is required");
      devCheck(options)
        .then((report) => {
          process.stdout.write(`${JSON.stringify(report)}\n`);
          process.exitCode = report.status === "passed" ? 0 : 1;
        })
        .catch(fail);
    } catch (error) {
      fail(error);
    }
  }
}
