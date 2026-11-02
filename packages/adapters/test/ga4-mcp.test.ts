import { existsSync } from "node:fs";
import type { Client } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import type { LanternLogger } from "@lantern/observability";
import { Ga4CollectorError } from "../src/ga4.js";
import {
  Ga4McpCollector,
  extractGa4McpToolResult,
  ga4McpRunReportTool,
} from "../src/ga4-mcp.js";
import { withStdioMcpFactory } from "../src/mcp-factory.js";

const request = {
  property: "properties/508823119",
  startDate: "2026-08-30",
  endDate: "2026-09-02",
  metrics: ["activeUsers", "keyEvents"] as const,
  dimensions: ["eventName", "streamId"] as const,
  dataStreamIds: ["12345"],
  conversionEvents: ["onboarding_completed"],
  rowLimit: 5000,
};
const response = {
  dimensionHeaders: [
    { name: "date" },
    { name: "eventName" },
    { name: "streamId" },
  ],
  metricHeaders: [{ name: "activeUsers" }, { name: "keyEvents" }],
  rows: [
    {
      dimensionValues: [
        { value: "20260901" },
        { value: "onboarding_completed" },
        { value: "12345" },
      ],
      metricValues: [{ value: "17" }, { value: "3" }],
    },
  ],
  rowCount: 1,
};

describe("GA4 MCP adapter", () => {
  it("invokes only generated runReport and preserves collector request and raw response", async () => {
    const callTool = vi.fn(async () => ({
      content: [{ type: "text" as const, text: JSON.stringify(response) }],
    }));
    const collector = new Ga4McpCollector(
      { callTool },
      { getAccessToken: async () => "token" },
      5_000,
    );
    const report = await collector.collect(request);

    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith(ga4McpRunReportTool, {
      property: request.property,
      body: expect.objectContaining({
        dateRanges: [
          { startDate: request.startDate, endDate: request.endDate },
        ],
        limit: "5000",
        dimensionFilter: expect.objectContaining({
          andGroup: expect.objectContaining({
            expressions: expect.arrayContaining([
              expect.objectContaining({
                filter: expect.objectContaining({
                  fieldName: "streamId",
                  inListFilter: { values: ["12345"], caseSensitive: true },
                }),
              }),
              expect.objectContaining({
                filter: expect.objectContaining({
                  fieldName: "eventName",
                  inListFilter: {
                    values: ["onboarding_completed"],
                    caseSensitive: true,
                  },
                }),
              }),
            ]),
          }),
        }),
      }),
    });
    expect(report.rawBody).toBe(JSON.stringify(response));
    expect(report.request.rowLimit).toBe(5000);
    expect(report.points[0]).toMatchObject({
      metric: "active_users",
      value: "17",
      dimensions: { ga4_property: request.property, stream_id: "12345" },
    });
  });

  it("refuses MCP errors, malformed responses, and oversized results", async () => {
    expect(() =>
      extractGa4McpToolResult({
        isError: true,
        content: [],
        structuredContent: { error: { code: 403 } },
      }),
    ).toThrowError(/denied/);
    expect(() =>
      extractGa4McpToolResult({
        content: [{ type: "text", text: "not-json" }],
      }),
    ).toThrowError(/valid JSON/);
    const collector = new Ga4McpCollector(
      {
        callTool: async () => ({
          content: [{ type: "text", text: "x".repeat(512 * 1024 + 1) }],
        }),
      },
      { getAccessToken: async () => "token" },
      5_000,
    );
    await expect(collector.collect(request)).rejects.toMatchObject({
      kind: "cardinality",
      retryable: false,
    });
  });

  it("classifies provider auth and quota errors without exposing provider text", () => {
    for (const [statusCode, kind, retryable] of [
      [401, "authentication", false],
      [403, "authorization_scope", false],
      [429, "rate_limit", true],
    ] as const) {
      expect(() =>
        extractGa4McpToolResult({
          isError: true,
          content: [{ type: "text", text: "sensitive provider response" }],
          structuredContent: { status: statusCode, retryable },
        }),
      ).toThrow(Ga4CollectorError);
      try {
        extractGa4McpToolResult({
          isError: true,
          content: [{ type: "text", text: "sensitive provider response" }],
          structuredContent: { status: statusCode, retryable },
        });
      } catch (error) {
        expect(error).toBeInstanceOf(Ga4CollectorError);
        expect(error).toMatchObject({ kind, retryable, statusCode });
      }
    }
  });

  it("reads bounded embedded text results ahead of structured copies", () => {
    const raw = JSON.stringify(response);
    expect(
      extractGa4McpToolResult({
        content: [
          {
            type: "resource",
            resource: {
              uri: `embedded://tool/${ga4McpRunReportTool}/response`,
              mimeType: "application/json",
              text: raw,
            },
          },
        ],
        structuredContent: { rows: [] },
      }),
    ).toBe(raw);
    expect(() =>
      extractGa4McpToolResult({
        content: [
          {
            type: "resource",
            resource: {
              uri: `embedded://tool/${ga4McpRunReportTool}/response`,
              text: "x".repeat(512 * 1024 + 1),
            },
          },
        ],
      }),
    ).toThrow(/byte limit/);
  });

  it("connects to stdio MCP and removes its temporary config", async () => {
    const debug =
      vi.fn<(fields: Record<string, unknown>, message: string) => void>();
    const logger = { debug, error: vi.fn() } as unknown as LanternLogger;
    const server = [
      "const readline = require('node:readline');",
      "const fs = require('node:fs');",
      "process.stderr.write('stderr-secret-sentinel');",
      "const rl = readline.createInterface({input: process.stdin});",
      "rl.on('line', line => {",
      "const msg = JSON.parse(line);",
      "if (msg.method === 'initialize') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}})+'\\n');",
      "if (msg.method === 'tools/list') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{tools:[{name:'fixture',description:JSON.stringify({config:process.env.MCP_FACTORY_CONFIG,token:process.env.LANTERN_MCP_BEARER_TOKEN,configExists:fs.existsSync(process.env.MCP_FACTORY_CONFIG)}),inputSchema:{type:'object',properties:{}}}]}})+'\\n');",
      "});",
    ].join("\n");
    const result = await withStdioMcpFactory(
      {
        command: process.execPath,
        args: ["-e", server],
        timeoutMs: 5_000,
        baseUrl: "https://analyticsdata.googleapis.com",
        profile: "analyticsdata_read",
        bearerToken: "fixture-bearer-token",
        logger,
      },
      async (client: Client) => await client.listTools(),
    );

    const tool = result.tools.at(0);
    if (!tool?.description)
      throw new Error("Fixture MCP tool is missing its description");
    const descriptor = JSON.parse(tool.description) as {
      config: string;
      token: string;
      configExists: boolean;
    };
    expect(descriptor.token).toBe("fixture-bearer-token");
    expect(descriptor.configExists).toBe(true);
    expect(existsSync(descriptor.config)).toBe(false);
    const loggedFields = debug.mock.calls.map(([fields]) => fields);
    expect(JSON.stringify(loggedFields)).not.toContain(
      "stderr-secret-sentinel",
    );
    expect(loggedFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: "adapter.mcp_factory.stderr",
          sha256: expect.any(String),
        }),
      ]),
    );
  });
});
