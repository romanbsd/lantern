import { describe, expect, it } from "vitest";
import { createLogger } from "@lantern/observability";
import { mnemonBackendOptionsFromEnv, mnemonNamespace } from "../src/index.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";

describe("Mnemon backend configuration", () => {
  it("derives opaque namespaces only from canonical UUID scope", () => {
    expect(mnemonNamespace({ companyId, applicationId })).toBe(
      `company:${companyId}:application:${applicationId}`,
    );
    expect(mnemonNamespace({ companyId, applicationId: null })).toBe(
      `company:${companyId}`,
    );
    expect(() =>
      mnemonNamespace({ companyId, applicationId: "Spore" }),
    ).toThrow(/canonical lowercase UUID/);
    expect(() =>
      mnemonNamespace({ companyId: companyId.toUpperCase(), applicationId }),
    ).toThrow(/canonical lowercase UUID/);
  });

  it("defaults to keyword retrieval and validates environment numbers", () => {
    const logger = createLogger({ service: "test", level: "silent" });
    expect(
      mnemonBackendOptionsFromEnv({ DATABASE_URL: "postgres://test" }, logger),
    ).toMatchObject({
      databaseUrl: "postgres://test",
      schema: "mnemon",
      embeddingFailureMode: "keyword",
      connectionTimeoutMs: 5_000,
      queryTimeoutMs: 15_000,
    });
    expect(() =>
      mnemonBackendOptionsFromEnv(
        {
          DATABASE_URL: "postgres://test",
          LANTERN_MNEMON_QUERY_TIMEOUT_MS: "zero",
        },
        logger,
      ),
    ).toThrow(/positive integer/);
    expect(() =>
      mnemonBackendOptionsFromEnv(
        {
          DATABASE_URL: "postgres://test",
          LANTERN_MNEMON_EMBED_FAILURE_MODE: "ignore",
        },
        logger,
      ),
    ).toThrow(/EMBED_FAILURE_MODE is invalid/);
  });
});
