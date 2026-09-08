#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { loadEnvFile } from "node:process";

try {
  loadEnvFile(".env");
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
  throw new Error(".env is required to record UnifAPI fixtures", {
    cause: error,
  });
}

if (!process.env.UNIFAPI_API_KEY?.trim()) {
  throw new Error("UNIFAPI_API_KEY is missing from .env");
}

const result = spawnSync(
  "./node_modules/.bin/vitest",
  [
    "run",
    "--config",
    "vitest.vcr.config.ts",
    "packages/adapters/test/unifapi.vcr.test.ts",
  ],
  {
    cwd: process.cwd(),
    env: { ...process.env, LANTERN_VCR_RECORD: "1" },
    stdio: "inherit",
  },
);

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
