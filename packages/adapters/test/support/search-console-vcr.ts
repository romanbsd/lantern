import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import nock from "nock";

type Definition = nock.Definition;
import {
  createGoogleServiceAccountTokenProvider,
  searchConsoleReadOnlyScope,
} from "../../src/index.js";

const fixtureName = "search-console-report.json";
const fixtureDirectory = fileURLToPath(
  new URL("../recordings/", import.meta.url),
);
const replaySiteUrl = "https://spore.example/";
const replayAccessToken = "vcr-replay-token";

export const searchConsoleVcrRequest = {
  startDate: "2026-09-01",
  endDate: "2026-09-07",
  metrics: ["clicks", "impressions", "ctr", "position"] as const,
  dimensions: [] as const,
  searchType: "web" as const,
  aggregationType: "auto" as const,
  rowLimit: 40,
};

export function searchConsoleVcrSiteUrl(): string {
  if (process.env.LANTERN_VCR_RECORD !== "1") return replaySiteUrl;
  const siteUrl = process.env.LANTERN_VCR_SEARCH_CONSOLE_SITE_URL?.trim();
  if (
    !siteUrl ||
    (!siteUrl.startsWith("https://") && !siteUrl.startsWith("sc-domain:"))
  ) {
    throw new Error(
      "LANTERN_VCR_SEARCH_CONSOLE_SITE_URL must be an https URL-prefix or sc-domain property while recording",
    );
  }
  return siteUrl;
}

export async function searchConsoleVcrAccessToken(): Promise<string> {
  if (process.env.LANTERN_VCR_RECORD !== "1") return replayAccessToken;
  return createGoogleServiceAccountTokenProvider(
    googleServiceAccountJson(),
    [searchConsoleReadOnlyScope],
    (phase, cause) =>
      new Error(`Search Console VCR ${phase} failed`, { cause }),
  ).getAccessToken();
}

export function searchConsoleVcrFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("accept-encoding", "identity");
  return fetch(input, { ...init, headers });
}

export async function withSearchConsoleVcr<T>(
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

function googleServiceAccountJson(): string {
  const inline =
    process.env.SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON?.trim() ??
    process.env.SPORE_GA4_SERVICE_ACCOUNT_JSON?.trim();
  if (inline) return inline;
  const path =
    process.env.SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON_FILE?.trim() ??
    process.env.SPORE_GA4_SERVICE_ACCOUNT_JSON_FILE?.trim();
  if (path) return readFileSync(path, "utf8");
  throw new Error(
    "Set SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON(_FILE), or the already authorized SPORE_GA4_SERVICE_ACCOUNT_JSON(_FILE), before recording",
  );
}

function sanitizeRecording(definitions: Definition[]): Definition[] {
  const siteUrl = process.env.LANTERN_VCR_SEARCH_CONSOLE_SITE_URL?.trim();
  const encodedSiteUrl = siteUrl ? encodeURIComponent(siteUrl) : null;
  const encodedReplaySiteUrl = encodeURIComponent(replaySiteUrl);
  const sanitized = definitions.map((definition) => ({
    ...definition,
    path:
      encodedSiteUrl === null
        ? definition.path
        : String(definition.path).replace(encodedSiteUrl, encodedReplaySiteUrl),
    reqheaders: {
      accept: "application/json",
      "content-type": "application/json",
    },
    rawHeaders: pickHeaders(definition.rawHeaders, ["content-type"]),
    response:
      siteUrl === undefined
        ? definition.response
        : replaceResponseValue(definition.response, siteUrl, replaySiteUrl),
  }));
  const serialized = JSON.stringify(sanitized);
  if (siteUrl && serialized.includes(siteUrl)) {
    throw new Error(
      "Refusing to write Search Console fixture containing the configured property",
    );
  }
  if (
    /authorization|bearer\s|private_key|client_email|assertion/i.test(
      serialized,
    )
  ) {
    throw new Error("Refusing to write Search Console fixture credentials");
  }
  return sanitized;
}

function replaceResponseValue(
  response: Definition["response"],
  from: string,
  to: string,
): Definition["response"] {
  if (typeof response === "string") return response.replaceAll(from, to);
  const serialized = JSON.stringify(response);
  return JSON.parse(serialized.replaceAll(from, to)) as Definition["response"];
}

function pickHeaders(
  headers: Definition["rawHeaders"] | Definition["reqheaders"],
  allowlist: readonly string[],
): Definition["rawHeaders"] | Definition["reqheaders"] {
  if (!headers) return undefined;
  const retained = Object.entries(headers).filter(([name]) =>
    allowlist.includes(name.toLowerCase()),
  );
  return retained.length > 0 ? Object.fromEntries(retained) : undefined;
}
