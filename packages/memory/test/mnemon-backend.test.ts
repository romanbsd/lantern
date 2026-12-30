import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createLogger } from "@lantern/observability";
import {
  MnemonDerivedMemoryBackend,
  mnemonBackendOptionsFromEnv,
  mnemonTenantId,
} from "../src/index.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "11111111-1111-4111-8111-111111111111";

describe("Mnemon backend configuration", () => {
  it("derives tenant IDs only from canonical UUID scope", () => {
    expect(mnemonTenantId({ companyId, applicationId })).toBe(
      `company:${companyId}:application:${applicationId}`,
    );
    expect(mnemonTenantId({ companyId, applicationId: null })).toBe(
      `company:${companyId}`,
    );
    expect(() => mnemonTenantId({ companyId, applicationId: "Spore" })).toThrow(
      /canonical lowercase UUID/,
    );
    expect(() =>
      mnemonTenantId({ companyId: companyId.toUpperCase(), applicationId }),
    ).toThrow(/canonical lowercase UUID/);
  });

  it("rejects the test-only RLS bypass outside tests", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(
        () =>
          new MnemonDerivedMemoryBackend({
            pool: new Pool(),
            logger: createLogger({ service: "test", level: "silent" }),
            allowRlsBypass: true,
          }),
      ).toThrow(/RLS bypass is permitted only in tests/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("defaults to keyword retrieval and validates environment options", () => {
    const logger = createLogger({ service: "test", level: "silent" });
    const pool = new Pool();
    expect(mnemonBackendOptionsFromEnv({}, logger, pool)).toMatchObject({
      pool,
      schema: "mnemon_lantern",
      embeddingFailureMode: "keyword",
    });
    expect(() =>
      mnemonBackendOptionsFromEnv(
        {
          LANTERN_MNEMON_EMBED_DIMENSIONS: "zero",
        },
        logger,
        pool,
      ),
    ).toThrow(/positive integer/);
    expect(() =>
      mnemonBackendOptionsFromEnv(
        {
          DATABASE_URL: "postgres://test",
          LANTERN_MNEMON_EMBED_FAILURE_MODE: "ignore",
        },
        logger,
        pool,
      ),
    ).toThrow(/EMBED_FAILURE_MODE is invalid/);
  });
});
