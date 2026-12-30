import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import nock from "nock";

type Definition = nock.Definition;
import { createGooglePlayCloudStorageTokenProvider } from "../../src/index.js";

const fixtureName = "google-play-store-performance.json";
const fixtureDirectory = fileURLToPath(
  new URL("../recordings/", import.meta.url),
);
const replayBucket = "pubsite_prod_0000000000000000000";
const replayPackageName = "com.demo.spore";
const replayAccountIdentity = `buckets/${replayBucket}/applications/${replayPackageName}`;
const replayAccessToken = "vcr-replay-token";
const replayGeneration = "1000000000000000";

export const googlePlayExportVcrRequest = {
  reportKind: "discovery" as const,
  startDate: "2026-08-01",
  endDate: "2026-09-08",
  rowLimit: 100,
  segmentLimit: 10,
  compressedByteLimit: 320 * 1_024,
  decompressedByteLimit: 2 * 1_024 * 1_024,
};

export function googlePlayExportVcrAccountIdentity(): string {
  if (process.env.LANTERN_VCR_RECORD !== "1") return replayAccountIdentity;
  const accountIdentity =
    process.env.LANTERN_VCR_GOOGLE_PLAY_EXPORT_ACCOUNT?.trim();
  if (
    !accountIdentity?.match(
      /^buckets\/pubsite_prod_(?:rev_)?[0-9]+\/applications\/[A-Za-z][A-Za-z0-9_.]+$/u,
    )
  ) {
    throw new Error(
      "LANTERN_VCR_GOOGLE_PLAY_EXPORT_ACCOUNT=buckets/<Play bucket>/applications/<package> is required while recording",
    );
  }
  return accountIdentity;
}

export async function googlePlayExportVcrAccessToken(): Promise<string> {
  if (process.env.LANTERN_VCR_RECORD !== "1") return replayAccessToken;
  return createGooglePlayCloudStorageTokenProvider(
    googlePlayServiceAccountJson(),
  ).getAccessToken();
}

export async function withGooglePlayExportVcr<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const isRecording = process.env.LANTERN_VCR_RECORD === "1";
  nock.back.fixtures = fixtureDirectory;
  nock.back.setMode(isRecording ? "update" : "lockdown");

  const { nockDone, context } = await nock.back(fixtureName, {
    afterRecord: sanitizeRecording,
  });
  try {
    const result = await operation();
    context.assertScopesFinished();
    return result;
  } finally {
    nockDone();
    nock.cleanAll();
    nock.enableNetConnect();
  }
}

function googlePlayServiceAccountJson(): string {
  const inline = process.env.SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim();
  if (inline) return inline;
  const path = process.env.SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_FILE?.trim();
  if (path) return readFileSync(path, "utf8");
  throw new Error(
    "Set SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON(_FILE) before recording",
  );
}

function sanitizeRecording(definitions: Definition[]): Definition[] {
  const accountIdentity =
    process.env.LANTERN_VCR_GOOGLE_PLAY_EXPORT_ACCOUNT?.trim();
  if (!accountIdentity) return definitions;
  const match = /^buckets\/(.+)\/applications\/(.+)$/u.exec(accountIdentity);
  if (!match?.[1] || !match[2])
    throw new Error("Invalid export account identity");
  const [, bucket, packageName] = match;
  if (packageName.length !== replayPackageName.length)
    throw new Error(
      "Replay package placeholder must preserve the UTF-16 fixture byte length",
    );
  const generation = definitions
    .map((definition) =>
      /[?&]generation=([0-9]+)/u.exec(String(definition.path)),
    )
    .find((candidate) => candidate?.[1])?.[1];
  const replacements: Array<[string, string]> = [
    [bucket, replayBucket],
    [packageName, replayPackageName],
    ...(generation
      ? ([[generation, replayGeneration]] as [string, string][])
      : []),
  ];

  const sanitized = definitions.map((definition) => ({
    ...definition,
    path: replaceStrings(String(definition.path), replacements),
    reqheaders: { "accept-encoding": "identity" },
    rawHeaders: pickResponseHeaders(definition.rawHeaders) ?? {},
    response: definition.responseIsBinary
      ? sanitizeCsvResponse(definition.response, packageName)
      : replaceResponseValue(definition.response, replacements),
  }));
  const serialized = JSON.stringify(sanitized);
  if (serialized.includes(bucket) || serialized.includes(packageName))
    throw new Error(
      "Refusing to write Google Play export fixture containing account identifiers",
    );
  if (
    /authorization|bearer\s|private_key|client_email|assertion/i.test(
      serialized,
    )
  )
    throw new Error("Refusing to write Google Play export fixture credentials");
  return sanitized;
}

function sanitizeCsvResponse(
  response: Definition["response"],
  packageName: string,
): NonNullable<Definition["response"]> {
  const encoded =
    typeof response === "string"
      ? response
      : Array.isArray(response) &&
          response.every((part) => typeof part === "string")
        ? response.join("")
        : null;
  if (encoded === null)
    throw new Error("Unexpected binary Google Play export recording format");
  const bytes = Buffer.from(encoded, "hex");
  const text = new TextDecoder("utf-16le").decode(bytes);
  if (!text.includes(packageName))
    throw new Error(
      "Recorded Google Play CSV did not contain the bound package",
    );
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const sanitized = text
    .replaceAll(packageName, replayPackageName)
    .split(newline)
    .map((line, index) => {
      if (index === 0 || line.length === 0) return line;
      const columns = line.split(",");
      return [
        ...columns.slice(0, 3),
        ...columns.slice(3).map((value) => value.replace(/[0-9]/gu, "0")),
      ].join(",");
    })
    .join(newline);
  const output = Buffer.from(`\ufeff${sanitized}`, "utf16le");
  if (output.byteLength !== bytes.byteLength)
    throw new Error("Sanitized Google Play CSV changed byte length");
  const hex = output.toString("hex");
  return typeof response === "string" ? hex : [hex];
}

function replaceResponseValue(
  response: Definition["response"],
  replacements: ReadonlyArray<readonly [string, string]>,
): NonNullable<Definition["response"]> {
  if (typeof response === "string")
    return replaceStrings(response, replacements);
  return JSON.parse(
    replaceStrings(JSON.stringify(response), replacements),
  ) as NonNullable<Definition["response"]>;
}

function replaceStrings(
  value: string,
  replacements: ReadonlyArray<readonly [string, string]>,
): string {
  return replacements.reduce(
    (current, [from, to]) => current.replaceAll(from, to),
    value,
  );
}

function pickResponseHeaders(
  headers: Definition["rawHeaders"],
): Definition["rawHeaders"] {
  if (!headers) return undefined;
  const retained = Object.entries(headers).filter(([name]) =>
    ["content-type"].includes(name.toLowerCase()),
  );
  return retained.length > 0 ? Object.fromEntries(retained) : undefined;
}
