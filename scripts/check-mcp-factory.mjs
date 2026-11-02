#!/usr/bin/env node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

const args = process.argv.slice(2);
if (args.length > 1 || (args[0] && args[0] !== "--contracts"))
  throw new Error("Usage: node scripts/check-mcp-factory.mjs [--contracts]");

// Discovery only: auth is explicitly disabled and no tool is executed.
const directory = await mkdtemp(join(tmpdir(), "lantern-mcp-check-"));
const toolsDir = resolve(process.env.LANTERN_TOOLS_DIR ?? "var/tools");
try {
  for (const [server, profile, required] of [
    ["google-play-mcp", null, "edits_insert"],
    [
      "google-analytics-mcp",
      "analyticsdata_read",
      "analyticsdata_v1beta_properties_runReport",
    ],
    ["app-store-connect-mcp", "all", "apps_getInstance"],
  ]) {
    const config = join(directory, `${server}.toml`);
    await writeFile(
      config,
      `base_url = "http://127.0.0.1:9/"\ntransport = "stdio"\n${profile ? `profiles = ["${profile}"]\n` : ""}[auth]\ntype = "none"\n`,
      { mode: 0o600 },
    );
    const client = new Client({
      name: "lantern-discovery-check",
      version: "1",
    });
    try {
      await client.connect(
        new StdioClientTransport({
          command: join(toolsDir, server),
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            MCP_FACTORY_CONFIG: config,
          },
          stderr: "pipe",
        }),
        { timeout: 10_000 },
      );
      const { tools } = await client.listTools(undefined, { timeout: 10_000 });
      const selected = tools.find((tool) => tool.name === required);
      if (!selected)
        throw new Error(`${server}: required tool missing: ${required}`);
      if (args[0] === "--contracts" && server === "google-analytics-mcp") {
        const { Ga4McpCollector } = await import(
          pathToFileURL(resolve("packages/adapters/dist/ga4-mcp.js")).href
        );
        const validate = new AjvJsonSchemaValidator().getValidator(
          selected.inputSchema,
        );
        const collector = new Ga4McpCollector(
          {
            callTool: (name, parameters) => {
              if (name !== required)
                throw new Error("Unexpected GA4 operation");
              const checked = validate(parameters);
              if (!checked.valid)
                throw new Error(
                  `GA4 MCP input contract mismatch: ${checked.errorMessage}`,
                );
              return Promise.resolve({
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      dimensionHeaders: [{ name: "date" }],
                      metricHeaders: [{ name: "activeUsers" }],
                      rows: [],
                      rowCount: 0,
                    }),
                  },
                ],
              });
            },
          },
          { getAccessToken: () => Promise.resolve("local-contract-probe") },
          5000,
        );
        await collector.collect({
          property: "properties/1",
          startDate: "2026-11-01",
          endDate: "2026-11-01",
          metrics: ["activeUsers"],
          dimensions: [],
          dataStreamIds: ["2"],
          conversionEvents: [],
          rowLimit: 5000,
        });
        process.stdout.write(
          "GA4 collector request matches the built MCP schema; 0 provider calls\n",
        );
      }
      if (args[0] === "--contracts" && server === "app-store-connect-mcp") {
        const { AppleMcpPublicationWriter, createAppleMcpPublicationScope } =
          await import(
            pathToFileURL(
              resolve("packages/adapters/dist/apple-mcp-publication.js"),
            ).href
          );
        const schemas = new Map(
          tools.map((tool) => [tool.name, tool.inputSchema]),
        );
        const validators = new Map();
        const writer = new AppleMcpPublicationWriter(
          {
            callTool: (name, parameters) => {
              if (!validators.has(name)) {
                const schema = schemas.get(name);
                if (!schema)
                  throw new Error(`Apple MCP operation missing: ${name}`);
                validators.set(
                  name,
                  new AjvJsonSchemaValidator().getValidator(schema),
                );
              }
              const checked = validators.get(name)(parameters);
              if (!checked.valid)
                throw new Error(
                  `Apple MCP input contract mismatch: ${checked.errorMessage}`,
                );
              return Promise.resolve({
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      data: {
                        id: parameters.id ?? "created-probe",
                        type: parameters.data.type,
                        attributes: {
                          locale: parameters.data.attributes.locale ?? "en-US",
                        },
                      },
                    }),
                  },
                ],
              });
            },
          },
          createAppleMcpPublicationScope({
            applicationId: "11111111-1111-4111-8111-111111111111",
            bundleId: "example.contract",
            appId: "1",
            locales: ["en-US", "fr-FR"],
            nativeReceipt: {
              app: { id: "1" },
              appInfo: { id: "info" },
              version: { id: "version", attributes: { platform: "IOS" } },
              appInfoLocalizations: [
                { id: "info-en", attributes: { locale: "en-US" } },
              ],
              versionLocalizations: [
                { id: "version-en", attributes: { locale: "en-US" } },
              ],
            },
          }),
        );
        await writer.callTool("asc_update_app_info_localization", {
          localizationId: "info-en",
          bundleId: "example.contract",
          source: "lantern",
          subtitle: "Probe",
        });
        await writer.callTool("asc_update_version_localization", {
          localizationId: "version-en",
          bundleId: "example.contract",
          source: "lantern",
          keywords: "probe",
        });
        await writer.createAppInfoLocalization({
          appInfoId: "info",
          locale: "fr-FR",
          name: "Probe",
        });
        await writer.createVersionLocalization({
          versionId: "version",
          locale: "fr-FR",
          keywords: "probe",
        });
        process.stdout.write(
          "All four Apple writer requests match the built MCP schemas; 0 provider calls\n",
        );
      }
      process.stdout.write(
        `${server}: ${tools.length} tools; required operation present; auth disabled; 0 provider calls\n`,
      );
    } finally {
      await client.close();
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
