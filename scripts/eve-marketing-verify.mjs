#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  marketingRoleIds,
  marketingRolePackRegistry,
} from "../packages/agent-runtime/dist/marketing-role-packs.js";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
// Eve 0.76 adds eve__skill only when the agent declares a skill. These roles
// declare none, so a catalog tool is unexpected. Session task tools stay
// optional: eve adds eve__task_wait and eve__task_cancel only when an authored
// tool can run as a task, and they do not grant an external actor.
const optionalFrameworkTools = new Set(["eve__task_wait", "eve__task_cancel"]);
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
  const expectedTools = new Set(
    rolePack.toolGrants.flatMap((grant) => {
      const tool = lanternEveTools.get(grant);
      return tool ? [tool] : [];
    }),
  );
  const activeTools = new Set(
    (manifest.tools ?? []).map((tool) => String(tool.name)),
  );
  for (const tool of manifest.tools ?? []) {
    assert(
      expectedTools.has(tool.name) || optionalFrameworkTools.has(tool.name),
      `${roleId}: unexpected active tool ${String(tool.name)}`,
    );
  }
  for (const tool of expectedTools) {
    assert(activeTools.has(tool), `${roleId}: missing active tool ${tool}`);
  }
}

console.log(
  `[VERIFY] ${marketingRoleIds.length} Eve marketing roles use direct OpenAI routing with role-granted Lantern tools, optional session task controls, and no catalog tools, skills, connections, or subagents`,
);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
