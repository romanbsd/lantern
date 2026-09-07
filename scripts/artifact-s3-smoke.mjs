#!/usr/bin/env node

import {
  deterministicArtifactSmokeBytes,
  runS3ArtifactSmoke,
  S3ArtifactBlobStore,
} from "../packages/adapters/dist/index.js";
import { resolveSecret } from "../packages/config/dist/index.js";

const applicationId = required("LANTERN_ARTIFACT_SMOKE_APPLICATION_ID");
if (
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    applicationId,
  )
)
  throw new Error("LANTERN_ARTIFACT_SMOKE_APPLICATION_ID must be a UUID");

const uri = required("LANTERN_ARTIFACT_S3_URI");
const byteSize = integer("LANTERN_ARTIFACT_SMOKE_BYTES", 768 * 1_024);
const maxBytes = integer(
  "LANTERN_MAX_OBJECT_ARTIFACT_BYTES",
  64 * 1_024 * 1_024,
);
if (byteSize <= 512 * 1_024)
  throw new Error("LANTERN_ARTIFACT_SMOKE_BYTES must exceed 524288");
if (byteSize > maxBytes)
  throw new Error(
    "LANTERN_ARTIFACT_SMOKE_BYTES exceeds LANTERN_MAX_OBJECT_ARTIFACT_BYTES",
  );

const accessKeyId = resolveSecret(process.env, {
  name: "AWS_ACCESS_KEY_ID",
  required: false,
});
const secretAccessKey = resolveSecret(process.env, {
  name: "AWS_SECRET_ACCESS_KEY",
  required: false,
});
const sessionToken = resolveSecret(process.env, {
  name: "AWS_SESSION_TOKEN",
  required: false,
});
if (Boolean(accessKeyId) !== Boolean(secretAccessKey))
  throw new Error(
    "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be configured together",
  );
if (sessionToken && (!accessKeyId || !secretAccessKey))
  throw new Error(
    "AWS_SESSION_TOKEN requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY",
  );

const encryption = optional("LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION");
if (encryption && !["AES256", "aws:kms"].includes(encryption))
  throw new Error(
    "LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION must be AES256 or aws:kms",
  );

const store = new S3ArtifactBlobStore({
  uri,
  region: optional("LANTERN_ARTIFACT_S3_REGION") ?? "us-east-1",
  forcePathStyle: boolean("LANTERN_ARTIFACT_S3_FORCE_PATH_STYLE", false),
  ...(optional("LANTERN_ARTIFACT_S3_ENDPOINT")
    ? { endpoint: optional("LANTERN_ARTIFACT_S3_ENDPOINT") }
    : {}),
  ...(encryption ? { serverSideEncryption: encryption } : {}),
  ...(optional("LANTERN_ARTIFACT_S3_KMS_KEY_ID")
    ? { kmsKeyId: optional("LANTERN_ARTIFACT_S3_KMS_KEY_ID") }
    : {}),
  ...(accessKeyId && secretAccessKey
    ? {
        credentials: {
          accessKeyId: accessKeyId.reveal(),
          secretAccessKey: secretAccessKey.reveal(),
          ...(sessionToken ? { sessionToken: sessionToken.reveal() } : {}),
        },
      }
    : {}),
});

try {
  const report = await runS3ArtifactSmoke(store, {
    applicationId,
    bytes: deterministicArtifactSmokeBytes(byteSize),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  store.close();
}

function required(name) {
  const value = optional(name);
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function optional(name) {
  return process.env[name]?.trim() || undefined;
}

function integer(name, fallback) {
  const raw = optional(name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Error(`${name} must be a positive safe integer`);
  return value;
}

function boolean(name, fallback) {
  const raw = optional(name);
  if (!raw) return fallback;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`${name} must be true or false`);
}
