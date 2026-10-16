import {
  readFileSync,
  existsSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  reviewTools,
  canonicalReviewRoot,
  validateSerenaReviewHome,
  context7Version,
  parseReviewConfiguration,
} from "./review-mcp-server.mjs";
import {
  isMain,
  fail,
  repositoryRoot,
  ocrConfigurationPath,
} from "./development-lib.mjs";

export const runtimeSdkVersion = "1.32.1";
export { context7Version, validateSerenaReviewHome };

export function configuredReviewTools(ocr, lanternRoot, home = homedir()) {
  const helper = join(home, ".opencodereview/mcp-tools/review-mcp-server.mjs");
  const names = {
    serena: "review_serena",
    codegraph: "review_codegraph",
    memory: "review_memory",
    docs: "review_docs",
    graph: "lantern_graph",
    dependencies: "lantern_dependencies",
  };
  return {
    ...ocr,
    mcp_servers: {
      ...ocr.mcp_servers,
      ...Object.fromEntries(
        Object.entries(names).map(([kind, name]) => [
          name,
          {
            command: "node",
            args: [helper, kind, lanternRoot],
            tools: [...reviewTools[kind]],
          },
        ]),
      ),
    },
  };
}

function atomicFile(path, content, original) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    if (
      original !== undefined &&
      (!existsSync(path) || !readFileSync(path).equals(original))
    )
      throw new Error(
        "Configuration changed during installation; refusing overwrite",
      );
    if (original === undefined && existsSync(path))
      throw new Error(
        "Configuration appeared during installation; refusing overwrite",
      );
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function installReviewRuntime(home = homedir()) {
  const directory = join(home, ".opencodereview/mcp-tools");
  const manifest = `${JSON.stringify({ name: "ocr-readonly-mcp-runtime", private: true, type: "module", dependencies: { "@modelcontextprotocol/sdk": runtimeSdkVersion } }, null, 2)}\n`;
  const packagePath = join(directory, "package.json");
  if (
    !existsSync(packagePath) ||
    readFileSync(packagePath, "utf8") !== manifest
  )
    atomicFile(
      packagePath,
      manifest,
      existsSync(packagePath) ? readFileSync(packagePath) : undefined,
    );
  const installed = join(
    directory,
    "node_modules/@modelcontextprotocol/sdk/package.json",
  );
  if (
    !existsSync(installed) ||
    JSON.parse(readFileSync(installed, "utf8")).version !== runtimeSdkVersion
  )
    execFileSync(
      "npm",
      [
        "install",
        "--prefix",
        directory,
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
      ],
      { stdio: "inherit", timeout: 120000 },
    );
  const source = readFileSync(
    fileURLToPath(new URL("./review-mcp-server.mjs", import.meta.url)),
  );
  const target = join(directory, "review-mcp-server.mjs");
  if (!existsSync(target) || !readFileSync(target).equals(source))
    atomicFile(
      target,
      source,
      existsSync(target) ? readFileSync(target) : undefined,
    );
  const serena = join(home, ".opencodereview/serena/serena_config.yml");
  if (!existsSync(serena))
    atomicFile(
      serena,
      "# Dedicated OCR configuration; do not permit project activation commands.\nagent_interface: tools\ntrusted_project_path_patterns: []\nbase_modes: []\ndefault_modes: [planning]\nprojects: []\nweb_dashboard: false\n",
      undefined,
    );
  validateSerenaReviewHome(readFileSync(serena, "utf8"));
  return {
    runtimeSha256: createHash("sha256").update(source).digest("hex"),
    sdkVersion: runtimeSdkVersion,
  };
}

export function installOcrTools({
  home = homedir(),
  root = repositoryRoot,
  apply = false,
  prepare = false,
} = {}) {
  const configPath = ocrConfigurationPath(home);
  if (!existsSync(configPath))
    throw new Error("OCR configuration is missing; initialize OCR first");
  const original = readFileSync(configPath);
  const before = parseReviewConfiguration(original.toString("utf8"));
  const canonical = canonicalReviewRoot(root);
  const after = configuredReviewTools(before, canonical, home);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  let runtime;
  if (apply || prepare) {
    runtime = installReviewRuntime(home);
    if (apply && changed) {
      const backup = `${configPath}.before-review-tools-${createHash("sha256").update(original).digest("hex")}`;
      if (!existsSync(backup))
        writeFileSync(backup, original, { flag: "wx", mode: 0o600 });
      else if (!readFileSync(backup).equals(original))
        throw new Error("Existing review configuration backup is inconsistent");
      atomicFile(configPath, `${JSON.stringify(after, null, 2)}\n`, original);
    }
  }
  const written = apply && changed;
  const preservationTarget = written
    ? parseReviewConfiguration(readFileSync(configPath, "utf8"))
    : after;
  return {
    eventType: "development.ocr_tools.configured",
    applied: apply,
    changed,
    preservationCheckedAgainst: written ? "saved_config" : "planned_config",
    preservedNonMcpSettings:
      JSON.stringify({ ...before, mcp_servers: undefined }) ===
      JSON.stringify({ ...preservationTarget, mcp_servers: undefined }),
    tools: Object.fromEntries(
      Object.entries(after.mcp_servers)
        .filter(
          ([name]) => name.startsWith("review_") || name.startsWith("lantern_"),
        )
        .map(([name, value]) => [name, value.tools]),
    ),
    ...runtime,
  };
}

if (isMain(import.meta.url)) {
  try {
    if (
      process.argv.length !== 3 ||
      !["--apply", "--check", "--prepare"].includes(process.argv[2])
    )
      throw new Error(
        "node scripts/install-ocr-mcp-tools.mjs --check|--prepare|--apply",
      );
    process.stdout.write(
      `${JSON.stringify(installOcrTools({ apply: process.argv[2] === "--apply", prepare: process.argv[2] === "--prepare" }))}\n`,
    );
  } catch (error) {
    fail(error);
  }
}
