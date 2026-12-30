import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import nock from "nock";

type Definition = nock.Definition;
import { createGooglePlayServiceAccountTokenProvider } from "../../src/index.js";

const fixtureName = "google-play-reviews-empty.json";
const fixtureDirectory = fileURLToPath(
  new URL("../recordings/", import.meta.url),
);
const replayAccountIdentity = "applications/org.example.lantern.replay";
const replayAccessToken = "vcr-replay-token";

export function googlePlayReviewsVcrAccountIdentity(): string {
  if (process.env.LANTERN_VCR_RECORD !== "1") return replayAccountIdentity;
  const accountIdentity = process.env.LANTERN_VCR_GOOGLE_PLAY_ACCOUNT?.trim();
  if (!accountIdentity?.match(/^applications\/[A-Za-z][A-Za-z0-9_.]+$/u))
    throw new Error(
      "LANTERN_VCR_GOOGLE_PLAY_ACCOUNT=applications/<package> is required while recording",
    );
  return accountIdentity;
}

export async function googlePlayReviewsVcrAccessToken(): Promise<string> {
  if (process.env.LANTERN_VCR_RECORD !== "1") return replayAccessToken;
  return createGooglePlayServiceAccountTokenProvider(
    googlePlayServiceAccountJson(),
  ).getAccessToken();
}

export function googlePlayReviewsVcrFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("accept-encoding", "identity");
  return fetch(input, { ...init, headers });
}

export async function withGooglePlayReviewsVcr<T>(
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
  const accountIdentity = process.env.LANTERN_VCR_GOOGLE_PLAY_ACCOUNT?.trim();
  const packageName = accountIdentity?.slice("applications/".length);
  const replayPackageName = replayAccountIdentity.slice("applications/".length);
  const sanitized = definitions.map((definition) => ({
    ...definition,
    path:
      packageName === undefined
        ? definition.path
        : String(definition.path).replaceAll(packageName, replayPackageName),
    reqheaders: { "accept-encoding": "identity" },
    rawHeaders: pickResponseHeaders(definition.rawHeaders) ?? {},
    // Never retain review text, author data, external IDs, or page tokens.
    response: {},
    responseIsBinary: false,
  }));
  const serialized = JSON.stringify(sanitized);
  if (packageName && serialized.includes(packageName))
    throw new Error(
      "Refusing to write Google Play reviews fixture containing the configured package",
    );
  if (
    /authorization|bearer\s|private_key|client_email|assertion|reviewId|authorName|userComment|nextPageToken/i.test(
      serialized,
    )
  )
    throw new Error(
      "Refusing to write Google Play reviews fixture containing credentials or customer data",
    );
  return sanitized;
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
