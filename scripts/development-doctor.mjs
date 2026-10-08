import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  git,
  fail,
  isMain,
  repositoryRoot,
  resolveRange,
  changedFiles,
} from "./development-lib.mjs";

export function assessGraph(status, coverage, committedAt, omittedPaths = 0) {
  const indexedAt = status.match(/indexed_at[:=]\s*(\S+)/)?.[1];
  const indexedMs = Date.parse(indexedAt ?? ""),
    commitMs = Date.parse(committedAt);
  const coverageIncomplete =
    /metadata_changed|not_tracked|not_indexed|parse_partial|parse_unusable|known_gaps|pending|unknown/.test(
      coverage,
    );
  const known = Number.isFinite(indexedMs) && Number.isFinite(commitMs);
  let state = "unknown";
  if (known && (indexedMs < commitMs || coverageIncomplete)) state = "stale";
  else if (known && /signal:\s*best_effort/.test(coverage))
    state = "best_effort_current";
  if (omittedPaths > 0 && state === "best_effort_current") state = "partial";
  return {
    status: state,
    indexedAt: indexedAt ?? null,
    coverageIncomplete,
    exhaustive: false,
  };
}
export async function developmentDoctor(from = "HEAD", root = repositoryRoot) {
  const range = resolveRange(root, from),
    committedAt = git(root, ["show", "-s", "--format=%cI", range.head]);
  const allPaths = changedFiles(root, range).filter((path) =>
    existsSync(join(root, path)),
  );
  const paths = allPaths.slice(0, 60);
  const client = new Client({
    name: "lantern-development-doctor",
    version: "1",
  });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "scripts/development-graph-mcp.mjs")],
    cwd: root,
    stderr: "inherit",
  });
  try {
    await client.connect(transport);
    const status = await client.callTool({
      name: "lantern_index_status",
      arguments: {},
    });
    const coverage = await client.callTool({
      name: "lantern_check_index_coverage",
      arguments: { paths },
    });
    if (status.isError || coverage.isError)
      throw new Error("Graph tool reported failure");
    const text = (result) =>
      result.content
        .filter((item) => item.type === "text")
        .map((item) => item.text)
        .join("\n");
    const graph = assessGraph(
      text(status),
      text(coverage),
      committedAt,
      allPaths.length - paths.length,
    );
    return {
      eventType: "development.freshness.checked",
      range,
      graph,
      checkedPaths: paths.length,
      omittedPaths: allPaths.length - paths.length,
      memory: {
        status: "not_checked",
        command: "hindsight_sync_status",
        bank: "coding-agent::lantern",
      },
    };
  } finally {
    await client.close();
  }
}
if (isMain(import.meta.url)) {
  if (process.argv.includes("--help"))
    process.stdout.write(
      "node scripts/development-doctor.mjs [BASE]\nChecks the read-only graph against commit time and touched-path coverage; stale/unknown is nonzero. Memory must be checked separately through Hindsight.\n",
    );
  else
    developmentDoctor(process.argv[2])
      .then((report) => {
        process.stdout.write(`${JSON.stringify(report)}\n`);
        process.exitCode =
          report.graph.status === "best_effort_current" ? 0 : 1;
      })
      .catch(fail);
}
