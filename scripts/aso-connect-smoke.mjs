#!/usr/bin/env node

import { createHash } from "node:crypto";
import { withStdioAsoConnect } from "../packages/adapters/dist/index.js";

const command =
  process.env.LANTERN_ASO_CONNECT_SMOKE_COMMAND ??
  process.env.LANTERN_ASO_CONNECT_COMMAND ??
  new URL("./run-aso-connect-mcp.sh", import.meta.url).pathname;
const args = process.env.LANTERN_ASO_CONNECT_SMOKE_ARGS_JSON
  ? JSON.parse(process.env.LANTERN_ASO_CONNECT_SMOKE_ARGS_JSON)
  : undefined;
const logger =
  process.env.LANTERN_ASO_CONNECT_SMOKE_DEBUG === "1"
    ? {
        debug: (details, message) => console.error(message, details),
        info: (details, message) => console.error(message, details),
        warn: (details, message) => console.error(message, details),
        error: (details, message) => console.error(message, details),
      }
    : undefined;
if (
  args !== undefined &&
  (!Array.isArray(args) || !args.every((item) => typeof item === "string"))
) {
  throw new Error(
    "LANTERN_ASO_CONNECT_SMOKE_ARGS_JSON must be a JSON string array",
  );
}

const proposal = {
  id: "11111111-1111-4111-8111-111111111111",
  applicationId: "22222222-2222-4222-8222-222222222222",
  platform: "apple_app_store",
  externalAppId: "123456789",
  baseSnapshotId: "33333333-3333-4333-8333-333333333333",
  baseRevisionSha256: "a".repeat(64),
  targetContent: {
    defaultLocale: "en-US",
    localizations: [
      {
        locale: "en-US",
        name: "Spore",
        subtitle: "Mindful microdosing",
        shortDescription: null,
        fullDescription: "A private companion.",
        promotionalText: null,
        keywords: ["microdose", "journal"],
        releaseNotes: null,
      },
    ],
    screenshots: [],
    rating: null,
    reviews: [],
  },
  targetContentSha256: "b".repeat(64),
  diff: [
    {
      op: "replace",
      path: "/localizations/0/subtitle",
      before: "Journal",
      after: "Mindful microdosing",
    },
  ],
  evidenceIds: ["44444444-4444-4444-8444-444444444444"],
  opportunityIds: [],
  status: "current",
  createdBy: "aso-connect-smoke",
  createdAt: new Date().toISOString(),
};

const result = await withStdioAsoConnect(
  { command, ...(args ? { args } : {}), timeoutMs: 120_000, logger },
  async (client) => client.validateProposal(proposal),
);
const digest = createHash("sha256")
  .update(JSON.stringify(result))
  .digest("hex");
console.log(
  JSON.stringify({
    provider: result.provider,
    kind: result.kind,
    valid: result.kind === "metadata_validation" ? result.valid : null,
    digest,
  }),
);
