import { isAbsolute } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const FIREPANDA_TOOL = "search";
const MAX_RESPONSE_BYTES = 256 * 1_024;
const MAX_RESULTS = 20;
const MAX_TITLE_CHARS = 300;
const MAX_DESCRIPTION_CHARS = 1_000;
const MAX_URL_CHARS = 2_048;

export type FirepandaSearchResult = {
  title: string;
  url: string;
  description: string;
};

export class FirepandaSearchError extends Error {
  override readonly name = "FirepandaSearchError";

  constructor(
    readonly code:
      | "command_unavailable"
      | "invalid_configuration"
      | "timeout"
      | "cancelled"
      | "transport_failed"
      | "tool_failed"
      | "invalid_response"
      | "response_too_large"
      | "transport_close_failed",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export async function searchWithFirepanda(input: {
  command: string;
  lightpandaCommand: string;
  query: string;
  limit: number;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<readonly FirepandaSearchResult[]> {
  if (
    !isAbsolute(input.command) ||
    !isAbsolute(input.lightpandaCommand) ||
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > MAX_RESULTS ||
    !Number.isInteger(input.timeoutMs) ||
    input.timeoutMs < 1_000 ||
    input.timeoutMs > 60_000 ||
    !input.query.trim()
  ) {
    throw new FirepandaSearchError(
      "invalid_configuration",
      "Firepanda search configuration is invalid",
    );
  }
  if (input.signal.aborted)
    throw new FirepandaSearchError("cancelled", "Firepanda search cancelled");

  const transport = new StdioClientTransport({
    command: input.command,
    args: ["--lightpanda", input.lightpandaCommand],
    env: {
      HOME: "/tmp",
      LOGNAME: "",
      PATH: "/usr/bin:/bin",
      SHELL: "",
      TERM: "",
      USER: "",
    },
    stderr: "pipe",
    maxBufferSize: MAX_RESPONSE_BYTES,
  });
  // Drain stderr without retaining or logging provider-controlled text.
  transport.stderr?.on("data", () => undefined);
  const client = new Client({
    name: "lantern-firepanda-search",
    version: "1.0.0",
  });
  const isSignalAborted = () => input.signal.aborted;
  let result: readonly FirepandaSearchResult[] | undefined;
  let failure: FirepandaSearchError | undefined;
  try {
    await client.connect(transport, {
      timeout: input.timeoutMs,
      maxTotalTimeout: input.timeoutMs,
    });
    const response = await client.callTool(
      {
        name: FIREPANDA_TOOL,
        arguments: {
          query: input.query,
          limit: input.limit,
          timeout: input.timeoutMs,
        },
      },
      {
        signal: input.signal,
        timeout: input.timeoutMs,
        maxTotalTimeout: input.timeoutMs,
      },
    );
    if (response.isError)
      throw new FirepandaSearchError(
        "tool_failed",
        "Firepanda search tool failed",
      );
    const payload =
      response.structuredContent ?? parseTextContent(response.content);
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, "utf8") > MAX_RESPONSE_BYTES)
      throw new FirepandaSearchError(
        "response_too_large",
        "Firepanda search response exceeded its size limit",
      );
    result = parseSearchResults(payload, input.limit);
  } catch (error) {
    if (error instanceof FirepandaSearchError) failure = error;
    else if (isSignalAborted())
      failure = new FirepandaSearchError(
        "cancelled",
        "Firepanda search cancelled",
        {
          cause: error,
        },
      );
    else if (isTimeoutError(error))
      failure = new FirepandaSearchError(
        "timeout",
        "Firepanda search timed out",
        {
          cause: error,
        },
      );
    else if (isMissingCommandError(error))
      failure = new FirepandaSearchError(
        "command_unavailable",
        "Configured Firepanda executable is unavailable",
        { cause: error },
      );
    else
      failure = new FirepandaSearchError(
        "transport_failed",
        "Firepanda search transport failed",
        { cause: error },
      );
  }

  try {
    await client.close();
  } catch (error) {
    throw new FirepandaSearchError(
      "transport_close_failed",
      "Firepanda search transport did not close cleanly",
      { cause: error },
    );
  }
  if (failure) throw failure;
  if (!result)
    throw new FirepandaSearchError(
      "invalid_response",
      "Firepanda response was empty",
    );
  return result;
}

function parseSearchResults(
  value: unknown,
  limit: number,
): readonly FirepandaSearchResult[] {
  if (!isRecord(value) || value.success !== true || !isRecord(value.data))
    throw new FirepandaSearchError(
      "invalid_response",
      "Firepanda response shape was invalid",
    );
  const rows = value.data.web;
  if (!Array.isArray(rows) || rows.length > limit)
    throw new FirepandaSearchError(
      "invalid_response",
      "Firepanda result count was invalid",
    );
  return rows.map((row) => {
    if (
      !isRecord(row) ||
      typeof row.title !== "string" ||
      typeof row.url !== "string" ||
      typeof row.description !== "string" ||
      row.title.length > MAX_TITLE_CHARS ||
      row.url.length > MAX_URL_CHARS ||
      row.description.length > MAX_DESCRIPTION_CHARS
    )
      throw new FirepandaSearchError(
        "invalid_response",
        "Firepanda result fields were invalid",
      );
    return {
      title: row.title,
      url: row.url,
      description: row.description,
    };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /timeout|timed out/i.test(error.name + error.message)
  );
}

function parseTextContent(content: readonly unknown[]): unknown {
  if (content.length !== 1)
    throw new FirepandaSearchError(
      "invalid_response",
      "Firepanda response content was invalid",
    );
  const block = content[0];
  if (
    typeof block !== "object" ||
    block === null ||
    !("type" in block) ||
    block.type !== "text" ||
    !("text" in block) ||
    typeof block.text !== "string"
  )
    throw new FirepandaSearchError(
      "invalid_response",
      "Firepanda response content was invalid",
    );
  try {
    return JSON.parse(block.text) as unknown;
  } catch {
    throw new FirepandaSearchError(
      "invalid_response",
      "Firepanda response JSON was invalid",
    );
  }
}

function isMissingCommandError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
