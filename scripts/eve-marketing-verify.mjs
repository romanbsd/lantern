#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  marketingRoleIds,
  marketingRolePackRegistry,
} from "../packages/agent-runtime/dist/marketing-role-packs.js";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const allowedFrameworkTools = new Set([
  "load_skill",
  "task_update",
  "task_cancel",
]);
const lanternEveTools = new Map([
  ["memory_recall", "memory_recall"],
  ["memory_remember", "memory_remember"],
  ["unifapi.public_data", "unifapi_public_data"],
]);

for (const roleId of marketingRoleIds) {
  const manifestPath = join(
    repositoryRoot,
    "apps",
    "eve-marketing-team",
    "agents",
    roleId,
    ".eve",
    "compile",
    "compiled-agent-manifest.json",
  );
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  assert(
    manifest.config?.name === roleId,
    `${roleId}: wrong compiled identity`,
  );
  assert(
    manifest.config?.model?.routing?.kind === "external" &&
      manifest.config?.model?.routing?.provider === "openai",
    `${roleId}: model is not routed through the direct OpenAI provider`,
  );
  assert(
    Number.isSafeInteger(manifest.config?.model?.contextWindowTokens) &&
      manifest.config.model.contextWindowTokens > 0,
    `${roleId}: missing explicit context window`,
  );
  assert(
    manifest.connections?.length === 0,
    `${roleId}: unexpected connection`,
  );
  assert(manifest.skills?.length === 0, `${roleId}: unexpected skill`);
  assert(manifest.subagents?.length === 0, `${roleId}: unexpected subagent`);
  const rolePack = marketingRolePackRegistry.requireRole(roleId);
  const expectedTools = new Set([
    ...allowedFrameworkTools,
    ...rolePack.toolGrants.flatMap((grant) => {
      const tool = lanternEveTools.get(grant);
      return tool ? [tool] : [];
    }),
  ]);
  const activeTools = new Set(
    (manifest.tools ?? []).map((tool) => String(tool.name)),
  );
  for (const tool of manifest.tools ?? []) {
    assert(
      expectedTools.has(tool.name),
      `${roleId}: unexpected active tool ${String(tool.name)}`,
    );
  }
  for (const tool of expectedTools) {
    assert(activeTools.has(tool), `${roleId}: missing active tool ${tool}`);
  }
}

console.log(
  `[VERIFY] ${marketingRoleIds.length} Eve marketing roles use direct OpenAI routing with only role-granted Lantern tools and no external tools, skills, connections, or subagents`,
);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
