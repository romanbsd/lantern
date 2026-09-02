import { createHash } from "node:crypto";
import type { AdapterManifest } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";

export type RegisteredAdapter = {
  manifest: AdapterManifest;
  enabled: boolean;
};

export class AdapterConflictError extends Error {
  override readonly name = "AdapterConflictError";
}

export class AdapterRegistry {
  private readonly entries = new Map<string, RegisteredAdapter>();

  register(entry: RegisteredAdapter): void {
    const manifest = parseCompanyDefinition<AdapterManifest>(
      "AdapterManifest",
      entry.manifest,
    );
    const key = adapterKey(manifest);
    if (this.entries.has(key)) {
      throw new AdapterConflictError(
        `Adapter version already registered: ${key}`,
      );
    }
    this.entries.set(key, { manifest, enabled: entry.enabled });
  }

  resolve(
    capability: string,
    applicationId: string | null,
  ): AdapterManifest | null {
    const matches = [...this.entries.values()].filter(
      ({ enabled, manifest }) =>
        enabled &&
        manifest.capabilities.includes(capability) &&
        (manifest.applicationId === applicationId ||
          manifest.applicationId === null),
    );
    const scoped = matches.filter(
      ({ manifest }) => manifest.applicationId === applicationId,
    );
    const candidates = scoped.length > 0 ? scoped : matches;
    if (candidates.length > 1) {
      throw new AdapterConflictError(
        `Multiple enabled adapters provide ${capability} for ${applicationId ?? "company"}`,
      );
    }
    return candidates[0]?.manifest ?? null;
  }

  list(): readonly RegisteredAdapter[] {
    return [...this.entries.values()];
  }
}

export function hashAdapterManifest(manifest: AdapterManifest): string {
  return createHash("sha256")
    .update(stableJson(manifest), "utf8")
    .digest("hex");
}

function adapterKey(manifest: AdapterManifest): string {
  return [
    manifest.adapterId,
    manifest.adapterVersion,
    manifest.applicationId ?? "company",
  ].join(":");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    throw new Error("Manifest must be JSON serializable");
  }
  const scalar = JSON.stringify(value);
  return scalar;
}
