import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import nock from "nock";

type Definition = nock.Definition;
import {
  daytonaSdkVersion,
  daytonaCustomSdkVersion,
  usesDaytonaCloud,
} from "../../src/daytona-coding-sandbox.js";

const fixtureName = "daytona-sandbox-lifecycle.json";
const fixtureDirectory = fileURLToPath(
  new URL("../recordings/", import.meta.url),
);
const daytonaVcrProvenancePath = new URL(
  "../recordings/daytona-sandbox-lifecycle.provenance.json",
  import.meta.url,
);

export const daytonaVcrApiKeyPlaceholder = "vcr-replay-key";
const daytonaVcrDefaultApiUrl = "https://app.daytona.io/api";

export type DaytonaVcrProvenance = {
  source: "synthetic" | "recorded";
  sdkVersion: string;
  recordedAt: string;
  note: string;
};

export function daytonaVcrProvenance(): DaytonaVcrProvenance {
  return JSON.parse(
    readFileSync(daytonaVcrProvenancePath, "utf8"),
  ) as DaytonaVcrProvenance;
}

export function daytonaVcrConfig(): {
  apiKey: string;
  apiUrl: string;
  target: string;
  image: string;
} {
  const base = {
    target: nonEmpty(process.env.LANTERN_DAYTONA_TARGET) ?? "us",
    image: "node:22-bookworm",
  };
  if (process.env.LANTERN_VCR_RECORD !== "1") {
    return {
      ...base,
      apiKey: daytonaVcrApiKeyPlaceholder,
      apiUrl: daytonaVcrDefaultApiUrl,
    };
  }
  const apiKey = process.env.LANTERN_DAYTONA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "LANTERN_DAYTONA_API_KEY is required when LANTERN_VCR_RECORD=1",
    );
  }
  return {
    ...base,
    apiKey,
    apiUrl:
      nonEmpty(process.env.LANTERN_DAYTONA_API_URL) ?? daytonaVcrDefaultApiUrl,
  };
}

export async function withDaytonaVcr<T>(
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
    if (isRecording) {
      const provenance: DaytonaVcrProvenance = {
        source: "recorded",
        sdkVersion: usesDaytonaCloud(daytonaVcrConfig().apiUrl)
          ? daytonaSdkVersion
          : daytonaCustomSdkVersion,
        recordedAt: new Date().toISOString(),
        note: "Recorded against the configured Daytona API; replay proves SDK/adapter compatibility with that response, not current provider behavior.",
      };
      writeFileSync(
        daytonaVcrProvenancePath,
        `${JSON.stringify(provenance, null, 2)}\n`,
      );
    }
    return result;
  } finally {
    nockDone();
    nock.cleanAll();
    nock.enableNetConnect();
  }
}

function sanitizeRecording(definitions: Definition[]): Definition[] {
  const apiKey = process.env.LANTERN_DAYTONA_API_KEY?.trim();
  const sanitized = definitions.map((definition) => ({
    ...definition,
    reqheaders: undefined,
    rawHeaders: { "content-type": "application/json" },
  }));
  const serialized = JSON.stringify(sanitized);
  if (apiKey && serialized.includes(apiKey)) {
    throw new Error(
      "Refusing to write a Daytona VCR fixture containing the API key",
    );
  }
  if (/authorization|bearer\s/i.test(serialized)) {
    throw new Error(
      "Refusing to write a Daytona VCR fixture containing authorization data",
    );
  }
  return sanitized;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  // Blank values fall back to defaults, like unset ones.
  if (!trimmed) return undefined;
  return trimmed;
}
