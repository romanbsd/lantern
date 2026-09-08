#!/usr/bin/env node

import { createHash } from "node:crypto";
import { withStdioAppMarketMcp } from "../packages/adapters/dist/index.js";

const command =
  process.env.LANTERN_APP_MARKET_MCP_COMMAND ??
  new URL("../vendor/app-market-mcp/dist/index.js", import.meta.url).pathname;
const keyword = process.env.LANTERN_APP_MARKET_SMOKE_KEYWORD ?? "habit tracker";

const output = await withStdioAppMarketMcp(
  { command, timeoutMs: 120_000 },
  async (client) => {
    await client.verify();
    const result = await client.collect("US", {
      kind: "market_map",
      keyword,
    });
    return {
      provider: result.provider,
      revision: result.adapterRevision,
      kind: result.kind,
      country: result.country,
      requiredToolsAvailable: true,
      payloadSha256: createHash("sha256")
        .update(JSON.stringify(result.data))
        .digest("hex"),
    };
  },
);

process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
