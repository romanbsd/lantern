import { fileURLToPath } from "node:url";
import nock from "nock";

type Definition = nock.Definition;

const fixtureName = "unifapi-seo-serp.json";
const fixtureDirectory = fileURLToPath(
  new URL("../recordings/", import.meta.url),
);

export const unifapiVcrCallId = "lantern-vcr-unifapi-serp";
export const unifapiVcrRequest = {
  query: "mushroom growing app",
  location: "us",
  language: "en",
  device: "mobile" as const,
  page: 1,
  limit: 5,
};

export function unifapiVcrApiKey(): string {
  if (process.env.LANTERN_VCR_RECORD !== "1") return "vcr-replay-key";

  const apiKey = process.env.UNIFAPI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("UNIFAPI_API_KEY is required when LANTERN_VCR_RECORD=1");
  }
  return apiKey;
}

export async function withUnifapiVcr<T>(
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

function sanitizeRecording(definitions: Definition[]): Definition[] {
  const apiKey = process.env.UNIFAPI_API_KEY?.trim();
  const sanitized = definitions.map((definition) => ({
    ...definition,
    reqheaders: {
      "idempotency-key": unifapiVcrCallId,
      "unifapi-version": "2026-07-01",
    },
    rawHeaders: pickResponseHeaders(definition.rawHeaders) ?? {},
  }));

  const serialized = JSON.stringify(sanitized);
  if (apiKey && serialized.includes(apiKey)) {
    throw new Error(
      "Refusing to write a VCR fixture containing UNIFAPI_API_KEY",
    );
  }
  if (/authorization|bearer\s/i.test(serialized)) {
    throw new Error(
      "Refusing to write a VCR fixture containing authorization data",
    );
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
