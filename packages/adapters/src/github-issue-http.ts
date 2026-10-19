export type GitHubIssueHttpBodyErrorCode =
  "aborted" | "timeout" | "invalid_provider_response";

export type GitHubIssueHttpErrorFactory = (
  code: GitHubIssueHttpBodyErrorCode,
  statusCode: number,
) => Error;

export type GitHubIssueBoundedJsonOptions = {
  maxBytes: number;
  requireJsonContentType: boolean;
  error: GitHubIssueHttpErrorFactory;
};

export function githubIssueAbortErrorCode(
  signal: AbortSignal,
): "aborted" | "timeout" {
  return signal.reason instanceof DOMException &&
    signal.reason.name === "TimeoutError"
    ? "timeout"
    : "aborted";
}

export function cancelGitHubIssueResponseBody(response: Response): void {
  if (response.body) void response.body.cancel().catch(() => undefined);
}

/** Read bounded JSON with cancellable streaming and sanitized caller errors. */
export async function readGitHubIssueBoundedJson(
  response: Response,
  signal: AbortSignal,
  options: GitHubIssueBoundedJsonOptions,
): Promise<unknown> {
  const statusCode = response.status;
  if (options.requireJsonContentType) {
    const contentType = response.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== "application/json" && !contentType?.endsWith("+json")) {
      cancelGitHubIssueResponseBody(response);
      throw options.error("invalid_provider_response", statusCode);
    }
  }

  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
    cancelGitHubIssueResponseBody(response);
    throw options.error("invalid_provider_response", statusCode);
  }
  if (!response.body)
    throw options.error("invalid_provider_response", statusCode);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(options.error(githubIssueAbortErrorCode(signal), statusCode));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > options.maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw options.error("invalid_provider_response", statusCode);
      }
      chunks.push(next.value);
    }
    if (signal.aborted)
      throw options.error(githubIssueAbortErrorCode(signal), statusCode);
  } catch {
    void reader.cancel().catch(() => undefined);
    if (signal.aborted)
      throw options.error(githubIssueAbortErrorCode(signal), statusCode);
    throw options.error("invalid_provider_response", statusCode);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw options.error("invalid_provider_response", statusCode);
  }
}
