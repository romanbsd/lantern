#!/usr/bin/env node
/* global process */

import { statSync } from "node:fs";
import { createInterface } from "node:readline";

const tools = [
  "edits_insert",
  "edits_details_get",
  "edits_listings_list",
  "edits_delete",
].map((name) => ({ name, description: name, inputSchema: { type: "object" } }));
if (process.argv.includes("--large-catalog")) {
  for (const tool of tools) tool.description = "x".repeat(400_000);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  const request = JSON.parse(line);
  if (request.method === "notifications/initialized") continue;
  if (request.method === "initialize") {
    respond(request.id, {
      protocolVersion: request.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "fixture-google-play-mcp", version: "1.0.0" },
    });
    continue;
  }
  if (request.method === "tools/list") {
    respond(request.id, { tools });
    continue;
  }
  if (request.method === "tools/call") {
    respond(request.id, toolResult(request.params.name));
    continue;
  }
  respondError(request.id, -32601, "method not found");
}

function toolResult(name) {
  if (name === "edits_insert") return jsonResult({ id: "fixture-edit" });
  if (name === "edits_details_get") {
    if (process.argv.includes("--provider-error")) {
      return {
        isError: true,
        structuredContent: { status: 403 },
        content: [
          {
            type: "text",
            text: 'upstream returned 403 Forbidden: {"error":{"code":403,"status":"PERMISSION_DENIED","message":"private-provider-secret"}}',
          },
        ],
      };
    }
    const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (
      !credentialsPath ||
      (statSync(credentialsPath).mode & 0o777) !== 0o600
    ) {
      return {
        content: [{ type: "text", text: "credential file mode was not 0600" }],
        isError: true,
      };
    }
    return jsonResult({ defaultLanguage: "en-US" });
  }
  if (name === "edits_listings_list") {
    return jsonResult({
      listings: [
        {
          language: "en-US",
          title: "Spore",
          shortDescription: "Fixture listing",
        },
      ],
    });
  }
  if (name === "edits_delete") return jsonResult({});
  return {
    content: [{ type: "text", text: "unexpected tool" }],
    isError: true,
  };
}

function jsonResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function respond(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function respondError(id, code, message) {
  process.stdout.write(
    `${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`,
  );
}
