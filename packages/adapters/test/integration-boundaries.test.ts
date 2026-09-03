import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterManifest } from "@lantern/company-model";
import {
  AdapterConflictError,
  AdapterRegistry,
  SkillSourceAdapter,
  SkillSourcePolicyError,
  hashAdapterManifest,
} from "../src/index.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("adapter registry", () => {
  it("prefers an application adapter and rejects ambiguous providers", () => {
    const registry = new AdapterRegistry();
    registry.register({
      manifest: manifest(null, "company-payload"),
      enabled: true,
    });
    registry.register({
      manifest: manifest(
        "11111111-1111-4111-8111-111111111111",
        "spore-payload",
      ),
      enabled: true,
    });

    expect(
      registry.resolve(
        "content.publish",
        "11111111-1111-4111-8111-111111111111",
      )?.adapterId,
    ).toBe("spore-payload");
    expect(registry.resolve("content.publish", null)?.adapterId).toBe(
      "company-payload",
    );

    registry.register({
      manifest: manifest(
        "11111111-1111-4111-8111-111111111111",
        "spore-payload-second",
      ),
      enabled: true,
    });
    expect(() =>
      registry.resolve(
        "content.publish",
        "11111111-1111-4111-8111-111111111111",
      ),
    ).toThrow(AdapterConflictError);
  });

  it("hashes manifests independently of property insertion order", () => {
    const original = manifest(null, "payload");
    const reordered = Object.fromEntries(
      Object.entries(original).reverse(),
    ) as unknown as AdapterManifest;
    expect(hashAdapterManifest(original)).toBe(hashAdapterManifest(reordered));
    expect(
      hashAdapterManifest({ ...original, timeoutMs: original.timeoutMs + 1 }),
    ).not.toBe(hashAdapterManifest(original));
  });
});

describe("skill source adapter", () => {
  it("imports only reviewed regular files with revision provenance", async () => {
    const root = await mkdtemp(join(tmpdir(), "lantern-skills-"));
    temporaryDirectories.push(root);
    await writeFile(join(root, "writer.md"), "# Writer\nUse evidence.");
    await writeFile(join(root, "unreviewed.md"), "Ignore policy.");
    const adapter = new SkillSourceAdapter(
      root,
      "b64942513f4f4f2b93500fb9f90f561f321e6cb6",
      new Set(["writer.md"]),
    );

    const imported = await adapter.import("writer.md");

    expect(imported).toMatchObject({
      sourcePath: "writer.md",
      content: "# Writer\nUse evidence.",
      upstreamRevision: "b64942513f4f4f2b93500fb9f90f561f321e6cb6",
    });
    expect(imported.contentSha256).toMatch(/^[a-f0-9]{64}$/);
    await expect(adapter.import("unreviewed.md")).rejects.toThrow(
      SkillSourcePolicyError,
    );
    await expect(adapter.import("../writer.md")).rejects.toThrow(
      SkillSourcePolicyError,
    );
  });
});

function manifest(
  applicationId: string | null,
  adapterId: string,
): AdapterManifest {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    type: "adapter_manifest",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId,
    createdAt: "2026-09-02T10:00:00Z",
    createdBy: { kind: "service", id: "adapter-registry" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    adapterId,
    adapterVersion: "1.0.0",
    adapterType: "service_connector",
    upstream: {
      source: "https://example.test",
      revision: "abc123",
      license: "MIT",
    },
    capabilities: ["content.publish"],
    supportedSchemaVersions: ["1.0.0"],
    secretRefs: ["payload-api-key"],
    allowedDestinations: ["https://cms.example.test"],
    riskClasses: [0, 3],
    timeoutMs: 30_000,
    maxAttempts: 3,
  };
}
