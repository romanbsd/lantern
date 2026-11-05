import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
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
  isDevelopmentScript,
} from "./development-lib.mjs";
import { affectedPackages, workspacePackages } from "./slice-context.mjs";

const excludedLintInputDirectories = new Set([
  ".git",
  ".lantern-dev",
  ".turbo",
  ".cache",
  "node_modules",
  "coverage",
  ".next",
  ".output",
  "vendor",
]);

function isDeclaration(file) {
  return /\.d\.(?:ts|mts|cts)$/.test(file);
}

function isTypeScriptConfig(file) {
  return /^tsconfig(?:\..+)?\.json$/.test(file);
}

function isLintableCmsSource(file) {
  return (
    file.startsWith("apps/cms/src/") &&
    /\.tsx?$/.test(file) &&
    !file.startsWith("apps/cms/src/migrations/") &&
    file !== "apps/cms/src/payload-types.ts"
  );
}

function compareStrings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function addFileInput(root, file, inputs) {
  const stat = lstatSync(join(root, file));
  if (stat.isFile()) {
    const bytes = readFileSync(join(root, file));
    inputs.push({
      path: file.split(sep).join("/"),
      byteLength: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
}

function collectWorkspaceInputs(root, packagePath, inputs) {
  const pending = [packagePath];
  const packageStat = lstatSync(join(root, packagePath));
  if (!packageStat.isDirectory()) return;
  while (pending.length) {
    const directory = pending.pop();
    const absolute = join(root, directory);
    const stat = lstatSync(absolute);
    if (!stat.isDirectory()) continue;
    const entries = readdirSync(absolute, { withFileTypes: true }).sort(
      (a, b) => compareStrings(a.name, b.name),
    );
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!excludedLintInputDirectories.has(entry.name)) pending.push(path);
      } else if (
        entry.isFile() &&
        (isDeclaration(entry.name) || isTypeScriptConfig(entry.name))
      ) {
        addFileInput(root, path, inputs);
      }
    }
  }
  addFileInput(root, join(packagePath, "package.json"), inputs);
}

export function typedLintCacheLocation(root, packages) {
  const inputs = [];
  const rootEntries = readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    compareStrings(a.name, b.name),
  );
  for (const entry of rootEntries) {
    if (
      entry.isSymbolicLink() ||
      !entry.isFile() ||
      !(
        entry.name === "package.json" ||
        /^(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$/.test(
          entry.name,
        ) ||
        isTypeScriptConfig(entry.name) ||
        /^eslint\.config\.[cm]?[jt]s$/.test(entry.name) ||
        /^\.eslintrc(?:\..+)?$/.test(entry.name)
      )
    )
      continue;
    addFileInput(root, entry.name, inputs);
  }
  for (const pkg of [...packages].sort((a, b) =>
    compareStrings(a.path, b.path),
  )) {
    collectWorkspaceInputs(root, pkg.path, inputs);
  }
  inputs.sort((a, b) => compareStrings(a.path, b.path));
  const identity = inputs.map((input) => [
    input.path,
    input.byteLength,
    input.sha256,
  ]);
  const hash = createHash("sha256")
    .update(JSON.stringify(identity))
    .digest("hex");
  return join(".lantern-dev", `eslint-${hash}`);
}

export function planChecks(root, files, packages, tests = []) {
  const existing = files.filter((file) => existsSync(join(root, file)));
  const format = existing.filter((file) =>
    /\.(?:[cm]?js|tsx?|json|ya?ml|md|css|scss)$/.test(file),
  );
  const lint = existing.filter((file) =>
    file.startsWith("apps/cms/")
      ? isLintableCmsSource(file)
      : /\.(?:[cm]?js|tsx?)$/.test(file) &&
        (!file.endsWith(".mjs") || isDevelopmentScript(file)),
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
              typedLintCacheLocation(root, packages),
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
            // Match the canonical suite's existing subprocess-test timeout.
            args: ["run", ...tests, "--maxWorkers=2", "--testTimeout=15000"],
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
                "--testTimeout=15000",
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
