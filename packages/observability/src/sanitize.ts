export const sensitiveKeyPattern =
  /(?:authorization|cookie|password|passwd|secret|token|api[_-]?key|credential|private[_-]?key)/i;

export function sanitizeForLogging(value: unknown): unknown {
  return sanitize(value, new WeakSet<object>(), 0);
}

function sanitize(
  value: unknown,
  visited: WeakSet<object>,
  depth: number,
): unknown {
  if (depth > 8) return "[MAX_DEPTH]";
  if (typeof value === "string") {
    return value.length > 4_096 ? `${value.slice(0, 4_096)}[TRUNCATED]` : value;
  }
  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "undefined"
  ) {
    return value;
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "symbol") return value.description ?? "[SYMBOL]";
  if (typeof value === "function") return "[FUNCTION]";
  if (value instanceof Error) {
    return {
      type: value.name,
      message: value.message,
      ...(value.cause !== undefined
        ? { cause: sanitize(value.cause, visited, depth + 1) }
        : {}),
    };
  }
  if (typeof value !== "object") return "[UNSUPPORTED]";
  if (visited.has(value)) return "[CIRCULAR]";
  visited.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitize(item, visited, depth + 1));
  }
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    output[key] = sensitiveKeyPattern.test(key)
      ? "[REDACTED]"
      : sanitize(item, visited, depth + 1);
  }
  return output;
}

export function normalizeError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string") return new Error(error);
  return new Error("Non-Error value thrown", {
    cause: sanitizeForLogging(error),
  });
}
