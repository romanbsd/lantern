import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import pino from "pino";
import { createDatabaseClient, PostgresRunStore } from "@lantern/db";
import { PgBossAgentTransport } from "./pg-boss-transport.js";
import { registerMarketingCapabilities } from "./marketing.js";
import { AgentWorkerRuntime } from "./worker-runtime.js";

const logger = pino();
const databaseUrl = required("DATABASE_URL");
const defaultModel = optional("LANTERN_OPENAI_MODEL", "gpt-5-mini");
const largeModel = optional("LANTERN_OPENAI_LARGE_MODEL", "gpt-5.5");
const inputPrice = positiveBigInt(
  "LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS",
);
const outputPrice = positiveBigInt(
  "LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS",
);
const largeInputPrice = positiveBigInt(
  "LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS",
);
const largeOutputPrice = positiveBigInt(
  "LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS",
);
const maxOutputTokens = positiveInteger(
  "LANTERN_OPENAI_MAX_OUTPUT_TOKENS",
  4_000,
);

const database = createDatabaseClient(databaseUrl);
const transport = PgBossAgentTransport.fromConnectionString(databaseUrl);
const runtime = new AgentWorkerRuntime(
  new PostgresRunStore(database.sql),
  transport,
);
registerMarketingCapabilities(runtime, database, {
  defaultModel: {
    model: defaultModel,
    inputMicrosPerMillionTokens: inputPrice,
    outputMicrosPerMillionTokens: outputPrice,
  },
  largeModel: {
    model: largeModel,
    inputMicrosPerMillionTokens: largeInputPrice,
    outputMicrosPerMillionTokens: largeOutputPrice,
  },
  maxOutputTokens,
});

await runtime.start();
const healthHost = optional("LANTERN_WORKER_HEALTH_HOST", "0.0.0.0");
const healthPort = positiveInteger("LANTERN_WORKER_HEALTH_PORT", 3_212);
const healthServer = createServer((request, response) => {
  void handleHealth(request, response);
});
async function handleHealth(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (request.method !== "GET" || request.url !== "/healthz") {
    response.writeHead(404).end();
    return;
  }

  try {
    await Promise.all([transport.health(), database.sql`SELECT 1`]);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "ok" }));
  } catch (error) {
    logger.error({ error }, "Lantern agent worker health check failed");
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "unavailable" }));
  }
}
await new Promise<void>((resolve, reject) => {
  healthServer.once("error", reject);
  healthServer.listen(healthPort, healthHost, () => {
    healthServer.off("error", reject);
    resolve();
  });
});
logger.info(
  { capabilities: 7, defaultModel, healthHost, healthPort, largeModel },
  "Lantern agent worker started",
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Lantern agent worker shutting down");
  try {
    await new Promise<void>((resolve, reject) => {
      healthServer.close((error) => (error ? reject(error) : resolve()));
    });
    await runtime.stop();
    await database.close();
  } catch (error) {
    logger.error({ error }, "Lantern agent worker shutdown failed");
    process.exitCode = 1;
  }
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value === undefined || value === "" ? fallback : value;
}

function positiveBigInt(name: string): bigint {
  const value = required(name);
  if (!/^\d+$/.test(value) || BigInt(value) <= 0n) {
    throw new Error(`${name} must be a positive integer`);
  }
  return BigInt(value);
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}
