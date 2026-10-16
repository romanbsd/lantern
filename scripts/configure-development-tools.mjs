import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fail, isMain, repositoryRoot } from "./development-lib.mjs";
import { graphReadTools } from "./development-graph-mcp.mjs";
import { dependencyToolName } from "./development-dependency-mcp.mjs";

export function configuredDevelopmentTools(
  hindsight,
  ocr,
  root = repositoryRoot,
) {
  const bank = hindsight.banks?.["coding-agent::lantern"] ?? {};
  return {
    hindsight: {
      ...hindsight,
      banks: {
        ...hindsight.banks,
        "coding-agent::lantern": {
          ...bank,
          gitIngest: "full",
          seedLimit: 50,
          autoInject: "pages",
          retainExtractionMode: "concise",
          customPages: {
            ...bank.customPages,
            "Development recipes": {
              source_query:
                "What exact current Lantern service/store seams, fixture setup, lock order, immutable migration rules, stable retry identity, and fail-closed review workflow should a developer reuse? Cite source paths and commits; distinguish tested facts from proposals and obsolete paths.",
              tags: ["knowledge:convention"],
            },
          },
        },
      },
    },
    ocr: {
      ...ocr,
      mcp_servers: {
        ...ocr.mcp_servers,
        lantern_dependencies: {
          // Resolve through PATH: Homebrew removes versioned Cellar paths on upgrade.
          command: "node",
          args: [join(root, "scripts/development-dependency-mcp.mjs")],
          tools: [dependencyToolName],
        },
        lantern_graph: {
          command: "node",
          args: [join(root, "scripts/development-graph-mcp.mjs")],
          tools: graphReadTools.map((name) => `lantern_${name}`),
        },
      },
    },
  };
}
export function configureTools(home, apply = false) {
  const paths = {
    hindsight: join(home, ".hindsight/coding-agent.json"),
    ocr: join(home, ".opencodereview/config.json"),
  };
  // Require existing configurations; do not invent credentials/provider settings.
  const before = Object.fromEntries(
    Object.entries(paths).map(([key, path]) => {
      if (!existsSync(path))
        throw new Error(
          `${key} configuration is missing; initialize the tool first`,
        );
      return [key, JSON.parse(readFileSync(path, "utf8"))];
    }),
  );
  const after = configuredDevelopmentTools(before.hindsight, before.ocr);
  const changed = Object.keys(paths).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  if (apply)
    for (const key of changed) {
      const original = readFileSync(paths[key]);
      const backup = `${paths[key]}.lantern-development-backup`;
      if (!existsSync(backup))
        writeFileSync(backup, original, { flag: "wx", mode: 0o600 });
      mkdirSync(dirname(paths[key]), { recursive: true, mode: 0o700 });
      const temporary = `${paths[key]}.lantern-development-${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, `${JSON.stringify(after[key], null, 2)}\n`, {
          flag: "wx",
          mode: 0o600,
        });
        if (!readFileSync(paths[key]).equals(original))
          throw new Error(
            `${key} configuration changed; refusing to overwrite it`,
          );
        renameSync(temporary, paths[key]);
      } finally {
        rmSync(temporary, { force: true });
      }
    }
  return {
    eventType: "development.tools.configured",
    applied: apply,
    changed,
    providerModelPreserved:
      before.ocr.provider === after.ocr.provider &&
      before.ocr.model === after.ocr.model,
    graphScope: "lantern_only",
    requiresNewSession: changed.includes("hindsight"),
  };
}
if (isMain(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 1 || !["--check", "--apply"].includes(args[0]))
      throw new Error(
        "node scripts/configure-development-tools.mjs --check|--apply (owner-only backups; no provider/model changes)",
      );
    process.stdout.write(
      `${JSON.stringify(configureTools(homedir(), args[0] === "--apply"))}\n`,
    );
  } catch (error) {
    fail(error);
  }
}
