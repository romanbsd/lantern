#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { signOpenSoulRequest } from "../packages/server/dist/opensoul-signature.js";

const [operation, argument] = process.argv.slice(2);
const baseUrl = process.env.LANTERN_URL ?? "http://127.0.0.1:3210";
const secret = process.env.LANTERN_OPENSOUL_SIGNING_SECRET;
const serviceId = process.env.LANTERN_OPENSOUL_SERVICE_ID ?? "opensoul";

if (!secret || secret.length < 32) {
  throw new Error(
    "LANTERN_OPENSOUL_SIGNING_SECRET must contain at least 32 characters",
  );
}

let method;
let path;
let body;
if (operation === "submit" && argument) {
  method = "POST";
  path = "/internal/opensoul/tasks";
  body = JSON.parse(await readFile(argument, "utf8"));
} else if ((operation === "get" || operation === "cancel") && argument) {
  const companyId = process.env.LANTERN_COMPANY_ID;
  if (!companyId) throw new Error("LANTERN_COMPANY_ID is required");
  method = operation === "get" ? "GET" : "POST";
  path =
    operation === "get"
      ? `/internal/opensoul/tasks/${encodeURIComponent(argument)}?companyId=${encodeURIComponent(companyId)}`
      : `/internal/opensoul/tasks/${encodeURIComponent(argument)}/cancel`;
  body = operation === "get" ? null : { companyId };
} else {
  throw new Error(
    "Usage: opensoul-task.mjs submit <task.json> | get <task-id> | cancel <task-id>",
  );
}

const issuedAt = new Date();
const signed = signOpenSoulRequest({
  secret,
  method,
  path,
  body,
  headers: {
    serviceId,
    issuedAt: issuedAt.toISOString(),
    expiresAt: new Date(issuedAt.getTime() + 60_000).toISOString(),
    nonce: randomUUID(),
  },
});
const response = await fetch(new URL(path, baseUrl), {
  method,
  headers: {
    accept: "application/json",
    ...(method === "POST" ? { "content-type": "application/json" } : {}),
    "x-lantern-service-id": signed.serviceId,
    "x-lantern-issued-at": signed.issuedAt,
    "x-lantern-expires-at": signed.expiresAt,
    "x-lantern-nonce": signed.nonce,
    "x-lantern-signature": signed.signature,
  },
  ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  signal: AbortSignal.timeout(30_000),
});
const text = await response.text();
if (!response.ok)
  throw new Error(`Lantern returned ${response.status}: ${text}`);
process.stdout.write(`${text}\n`);
