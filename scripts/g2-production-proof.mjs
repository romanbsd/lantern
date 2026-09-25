#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import {
  createDatabaseClient,
  PostgresG2ProductionProofStore,
} from "../packages/db/dist/index.js";

const [referencesPath] = process.argv.slice(2);
if (!referencesPath)
  throw new Error(
    "Usage: pnpm proof:g2 -- <references.json> (requires DATABASE_URL and pnpm build)",
  );
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const references = JSON.parse(await readFile(referencesPath, "utf8"));
const database = createDatabaseClient(process.env.DATABASE_URL);
try {
  const report = await new PostgresG2ProductionProofStore(database.sql).verify(
    references,
  );
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 2;
} finally {
  await database.close();
}
