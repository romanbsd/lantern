import { fileURLToPath } from "node:url";
import nock, { type Definition } from "nock";

const fixtureName = "nomic-http-embedding.json";
const fixtureDirectory = fileURLToPath(
  new URL("../recordings/", import.meta.url),
);

export const recordedEmbeddingEndpoint =
  "https://nomic-embed-text-ah1w.onrender.com";
export const recordedEmbeddingInput = "lantern external integration contract";

export async function withHttpEmbeddingVcr<T>(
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
  const sanitized = definitions.map((definition) => ({
    ...definition,
    reqheaders: { "content-type": "application/json" },
    rawHeaders: pickResponseHeaders(definition.rawHeaders),
  }));
  const serialized = JSON.stringify(sanitized);
  if (/authorization|bearer\s|api[-_]?key/i.test(serialized)) {
    throw new Error(
      "Refusing to write an embedding VCR fixture containing credentials",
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
