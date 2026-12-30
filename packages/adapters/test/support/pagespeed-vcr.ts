import { fileURLToPath } from "node:url";
import nock from "nock";

type Definition = nock.Definition;

const fixtureName = "pagespeed-mobile.json";
const fixtureDirectory = fileURLToPath(
  new URL("../recordings/", import.meta.url),
);

export const pageSpeedVcrTarget = "https://example.com/";
export const pageSpeedVcrApiKeyPlaceholder = "vcr-replay-key";

export function pageSpeedVcrApiKey(): string {
  if (process.env.LANTERN_VCR_RECORD !== "1") {
    return pageSpeedVcrApiKeyPlaceholder;
  }
  const apiKey = process.env.LANTERN_PAGESPEED_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "LANTERN_PAGESPEED_API_KEY is required when LANTERN_VCR_RECORD=1",
    );
  }
  return apiKey;
}

export async function withPageSpeedVcr<T>(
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
  const apiKey = process.env.LANTERN_PAGESPEED_API_KEY?.trim();
  const sanitized = definitions.map((definition) => ({
    ...definition,
    path: String(definition.path).replace(
      /([?&]key=)[^&]*/u,
      `$1${pageSpeedVcrApiKeyPlaceholder}`,
    ),
    reqheaders: { accept: "application/json" },
    rawHeaders: pickResponseHeaders(definition.rawHeaders) ?? {},
  }));
  const serialized = JSON.stringify(sanitized);
  if (apiKey && serialized.includes(apiKey)) {
    throw new Error(
      "Refusing to write a PageSpeed VCR fixture containing the API key",
    );
  }
  if (/authorization|bearer\s/i.test(serialized)) {
    throw new Error(
      "Refusing to write a PageSpeed VCR fixture containing authorization data",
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
