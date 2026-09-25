#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { loadEnvFile } from "node:process";

const recordings = {
  embeddings: "packages/mnemon/test/http-embedding-provider.vcr.test.ts",
  ga4: "packages/adapters/test/ga4.vcr.test.ts",
  "google-play": "packages/adapters/test/google-play.vcr.test.ts",
  "google-play-export": "packages/adapters/test/google-play-export.vcr.test.ts",
  "google-play-reviews":
    "packages/adapters/test/google-play-reviews.vcr.test.ts",
  daytona: "packages/adapters/test/daytona-coding-sandbox.vcr.test.ts",
  pagespeed: "packages/adapters/test/pagespeed.vcr.test.ts",
  "search-console": "packages/adapters/test/search-console.vcr.test.ts",
};
const selection = process.argv[2];
const testPath = recordings[selection];
if (!testPath) {
  throw new Error(
    `Choose one external fixture: ${Object.keys(recordings).join(", ")}`,
  );
}

try {
  loadEnvFile(".env");
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

const result = spawnSync(
  "./node_modules/.bin/vitest",
  ["run", "--config", "vitest.vcr.config.ts", testPath],
  {
    cwd: process.cwd(),
    env: { ...process.env, LANTERN_VCR_RECORD: "1" },
    stdio: "inherit",
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
