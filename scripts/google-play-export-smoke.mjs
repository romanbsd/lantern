#!/usr/bin/env node

import {
  createGooglePlayCloudStorageTokenProvider,
  GooglePlayCloudStorageCollector,
} from "../packages/adapters/dist/index.js";
import { resolveSecret } from "../packages/config/dist/index.js";

const accountIdentity = required("LANTERN_GOOGLE_PLAY_EXPORT_ACCOUNT_IDENTITY");
const reportKind = required("LANTERN_GOOGLE_PLAY_EXPORT_REPORT_KIND");
const startDate = required("LANTERN_GOOGLE_PLAY_EXPORT_START_DATE");
const endDate = required("LANTERN_GOOGLE_PLAY_EXPORT_END_DATE");
if (!["downloads", "discovery", "ratings", "purchases"].includes(reportKind))
  throw new Error(
    "LANTERN_GOOGLE_PLAY_EXPORT_REPORT_KIND must be downloads, discovery, ratings, or purchases",
  );

const secret = resolveSecret(process.env, {
  name: "LANTERN_GOOGLE_PLAY_EXPORT_SERVICE_ACCOUNT_JSON",
}).reveal();
const report = await new GooglePlayCloudStorageCollector(
  createGooglePlayCloudStorageTokenProvider(secret),
  Number(process.env.LANTERN_GOOGLE_PLAY_EXPORT_TIMEOUT_MS ?? "30000"),
).collect({
  accountIdentity,
  reportKind,
  startDate,
  endDate,
  rowLimit: 1_250,
  segmentLimit: 20,
  compressedByteLimit: 320 * 1_024,
  decompressedByteLimit: 2 * 1_024 * 1_024,
});

const raw = JSON.parse(report.rawBody);
process.stdout.write(
  `${JSON.stringify(
    {
      provider: report.provider,
      accountIdentity: report.accountIdentity,
      reportKind,
      objectIdentities: (raw.objects ?? []).map((object) => ({
        name: object.name,
        generation: object.generation,
        size: object.size,
        updated: object.updated,
        md5Hash: object.md5Hash ?? null,
        crc32c: object.crc32c ?? null,
      })),
      rowCount: report.rowCount,
      pointCount: report.points.length,
      sourceUpdatedAt: report.sourceUpdatedAt,
      sensitivity: report.sensitivity,
    },
    null,
    2,
  )}\n`,
);

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}
