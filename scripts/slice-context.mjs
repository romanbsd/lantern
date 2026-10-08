import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  changedFiles,
  fail,
  fingerprint,
  git,
  isMain,
  repositoryRoot,
  resolveRange,
  graphProject,
} from "./development-lib.mjs";

export function workspacePackages(root) {
  return ["packages", "apps"].flatMap((directory) =>
    readdirSync(join(root, directory)).flatMap((name) => {
      const path = `${directory}/${name}`,
        manifest = join(root, path, "package.json");
      if (!existsSync(manifest)) return [];
      const data = JSON.parse(readFileSync(manifest, "utf8"));
      return [
        {
          name: data.name,
          path,
          dependencies: Object.keys({
            ...data.dependencies,
            ...data.devDependencies,
          }),
          scripts: data.scripts ?? {},
        },
      ];
    }),
  );
}
export function affectedPackages(packages, files) {
  // Root configuration, scripts and cross-package fixtures require conservative validation.
  const global = files.some(
    (file) =>
      !packages.some((pkg) => file.startsWith(`${pkg.path}/`)) &&
      !file.startsWith("docs/") &&
      !file.endsWith(".md"),
  );
  const affected = new Set(
    packages
      .filter(
        (pkg) =>
          global || files.some((file) => file.startsWith(`${pkg.path}/`)),
      )
      .map((pkg) => pkg.name),
  );
  let expanded;
  do {
    expanded = false;
    for (const pkg of packages)
      if (
        !affected.has(pkg.name) &&
        pkg.dependencies.some((dep) => affected.has(dep))
      ) {
        affected.add(pkg.name);
        expanded = true;
      }
  } while (expanded);
  return packages.filter((pkg) => affected.has(pkg.name));
}
export function sliceContext(root, from, to = "HEAD") {
  const range = resolveRange(root, from, to),
    files = changedFiles(root, range);
  return {
    schemaVersion: 1,
    kind: "slice-context",
    range,
    inputSha256: fingerprint(root),
    nodeVersion: process.version,
    dirty: Boolean(git(root, ["status", "--porcelain"])),
    changedFileCount: files.length,
    changedFiles: files.slice(0, 60),
    omittedFiles: Math.max(0, files.length - 60),
    affectedPackages: affectedPackages(workspacePackages(root), files).map(
      ({ name, path }) => ({ name, path }),
    ),
    graph: {
      status: "not_checked",
      command: {
        command: "codebase-memory-mcp",
        args: [
          "cli",
          "index_status",
          JSON.stringify({ project: graphProject }),
        ],
      },
      refresh: {
        command: "codebase-memory-mcp",
        args: ["cli", "index_repository", JSON.stringify({ repo_path: root })],
      },
    },
    memory: {
      status: "not_checked",
      bank: "coding-agent::lantern",
      required:
        "Search Hindsight first; verify current source and call hindsight_sync_status",
    },
    runbook: "docs/development-seams.md",
    gate: "./scripts/quality.sh plus production build and relevant real PostgreSQL suites; cheap checks are not slice acceptance",
  };
}
if (isMain(import.meta.url)) {
  if (process.argv.includes("--help"))
    process.stdout.write(
      "node scripts/slice-context.mjs BASE [HEAD]\nProduces bounded commit-bound context, never a claim of graph or memory freshness.\n",
    );
  else {
    try {
      const args = process.argv.slice(2);
      if (!args.length || args.length > 2)
        throw new Error("Specify BASE and optional HEAD");
      process.stdout.write(
        `${JSON.stringify(sliceContext(repositoryRoot, ...args), null, 2)}\n`,
      );
    } catch (error) {
      fail(error);
    }
  }
}
