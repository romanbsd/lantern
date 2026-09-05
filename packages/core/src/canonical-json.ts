import { createHash } from "node:crypto";
import { canonicalize } from "json-canonicalize";

export function canonicalJson(value: unknown): string {
  try {
    const serialized = JSON.stringify(value, (_key, current: unknown) => {
      if (
        current === undefined ||
        typeof current === "bigint" ||
        typeof current === "function" ||
        typeof current === "symbol" ||
        (typeof current === "number" && !Number.isFinite(current))
      ) {
        throw new TypeError("unsupported JSON value");
      }
      return current;
    });
    const result = canonicalize(JSON.parse(serialized) as unknown);
    if (typeof result !== "string") throw new Error("unsupported root value");
    return result;
  } catch (error) {
    throw new Error("Canonical JSON values must be JSON serializable", {
      cause: error,
    });
  }
}

export function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
