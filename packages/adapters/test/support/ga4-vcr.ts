import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import nock from "nock";

type Definition = nock.Definition;
import { createGoogleServiceAccountTokenProvider } from "../../src/index.js";

const fixtureName = "ga4-run-report.json";
const fixtureDirectory = fileURLToPath(
  new URL("../recordings/", import.meta.url),
);
const replayProperty = "properties/123456789";
const replayAccessToken = "vcr-replay-token";

export const ga4VcrRequest = {
  startDate: "2026-08-01",
  endDate: "2026-08-31",
  metrics: ["activeUsers", "sessions"] as const,
  dimensions: [] as const,
  dataStreamIds: [] as const,
  conversionEvents: [] as const,
  rowLimit: 40,
};

export function ga4VcrProperty(): string {
  if (process.env.LANTERN_VCR_RECORD !== "1") return replayProperty;
  const property = process.env.LANTERN_VCR_GA4_PROPERTY?.trim();
  if (!property?.match(/^properties\/[1-9][0-9]*$/u)) {
    throw new Error(
      "LANTERN_VCR_GA4_PROPERTY=properties/<id> is required when recording",
    );
  }
  return property;
}

export async function ga4VcrAccessToken(): Promise<string> {
  if (process.env.LANTERN_VCR_RECORD !== "1") return replayAccessToken;
  const secretJson = googleServiceAccountJson();
  return createGoogleServiceAccountTokenProvider(
    secretJson,
    ["https://www.googleapis.com/auth/analytics.readonly"],
    (phase, cause) => new Error(`GA4 VCR ${phase} failed`, { cause }),
  ).getAccessToken();
}

export async function withGa4Vcr<T>(operation: () => Promise<T>): Promise<T> {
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

function googleServiceAccountJson(): string {
  const inline = process.env.SPORE_GA4_SERVICE_ACCOUNT_JSON?.trim();
  if (inline) return inline;
  const path = process.env.SPORE_GA4_SERVICE_ACCOUNT_JSON_FILE?.trim();
  if (path) return readFileSync(path, "utf8");
  throw new Error(
    "SPORE_GA4_SERVICE_ACCOUNT_JSON or SPORE_GA4_SERVICE_ACCOUNT_JSON_FILE is required when recording",
  );
}

function sanitizeRecording(definitions: Definition[]): Definition[] {
  const property = process.env.LANTERN_VCR_GA4_PROPERTY?.trim();
  const sanitized = definitions.map((definition) => ({
    ...definition,
    path: String(definition.path).replace(
      /\/v1beta\/properties\/[1-9][0-9]*:runReport/u,
      `/v1beta/${replayProperty}:runReport`,
    ),
    reqheaders: {
      accept: "application/json",
      "content-type": "application/json",
    },
    rawHeaders: pickResponseHeaders(definition.rawHeaders) ?? {},
  }));
  const serialized = JSON.stringify(sanitized);
  if (property && serialized.includes(property)) {
    throw new Error(
      "Refusing to write a GA4 fixture containing the property ID",
    );
  }
  if (
    /authorization|bearer\s|private_key|client_email|assertion/i.test(
      serialized,
    )
  ) {
    throw new Error("Refusing to write a GA4 fixture containing credentials");
  }
  return sanitized;
}

function pickResponseHeaders(
  headers: Definition["rawHeaders"],
): Definition["rawHeaders"] {
  if (!headers) return undefined;
  const retained = Object.entries(headers).filter(([name]) =>
    ["content-encoding", "content-type"].includes(name.toLowerCase()),
  );
  return retained.length > 0 ? Object.fromEntries(retained) : undefined;
}
