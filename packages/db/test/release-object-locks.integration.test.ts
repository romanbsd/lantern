import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  lockReleaseObjectEvidence,
  releaseObjectIdentityFromContent,
} from "../src/index.js";

describe("releaseObjectIdentityFromContent", () => {
  it("extracts the identity from well-shaped content, coercing a numeric version code", () => {
    expect(
      releaseObjectIdentityFromContent({
        artifactId: "artifact-1",
        track: "production",
        versionCode: 42,
      }),
    ).toEqual({
      artifactId: "artifact-1",
      track: "production",
      versionCode: "42",
    });
  });

  it("returns null for non-object content", () => {
    expect(releaseObjectIdentityFromContent(null)).toBeNull();
    expect(releaseObjectIdentityFromContent(undefined)).toBeNull();
    expect(releaseObjectIdentityFromContent("not an object")).toBeNull();
    expect(releaseObjectIdentityFromContent(42)).toBeNull();
  });

  it("returns null when a required field is missing or mistyped", () => {
    expect(
      releaseObjectIdentityFromContent({
        artifactId: "artifact-1",
        track: "production",
      }),
    ).toBeNull();
    expect(
      releaseObjectIdentityFromContent({
        artifactId: 1,
        track: "production",
        versionCode: "1",
      }),
    ).toBeNull();
    expect(
      releaseObjectIdentityFromContent({
        artifactId: "artifact-1",
        track: "production",
        versionCode: true,
      }),
    ).toBeNull();
  });
});

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("lockReleaseObjectEvidence PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_lock_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const applicationId = "11111111-1111-4111-8111-111111111111";
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 2, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await sql.unsafe("SELECT pg_advisory_lock(724651990)");
    try {
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651990)");
    }
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("rejects a pool-level handle instead of taking a lock that would release immediately", async () => {
    await expect(
      lockReleaseObjectEvidence(sql, applicationId, {
        artifactId: "artifact-pool",
        track: "production",
        versionCode: "1",
      }),
    ).rejects.toThrow(
      "lockReleaseObjectEvidence requires a transaction handle",
    );
  });

  it("serialises transitions on the same release object across connections", async () => {
    const release = {
      artifactId: `artifact-${randomUUID()}`,
      track: "production",
      versionCode: "1",
    };

    const holder = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema}, public` },
    });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let release_!: () => void;
    const held = new Promise<void>((resolve) => {
      release_ = resolve;
    });

    try {
      const holding = holder.begin(async (tx) => {
        await lockReleaseObjectEvidence(tx, applicationId, release);
        locked();
        await held;
      });
      await acquired;

      let settled = false;
      const contended = sql
        .begin(async (tx) => {
          await lockReleaseObjectEvidence(tx, applicationId, release);
        })
        .finally(() => {
          settled = true;
        });

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(settled).toBe(false);

      release_();
      await holding;
      await contended;
      expect(settled).toBe(true);
    } finally {
      await holder.end({ timeout: 5 });
    }
  });

  it("does not serialise transitions on a different release object", async () => {
    const holder = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema}, public` },
    });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let release_!: () => void;
    const held = new Promise<void>((resolve) => {
      release_ = resolve;
    });

    try {
      const holding = holder.begin(async (tx) => {
        await lockReleaseObjectEvidence(tx, applicationId, {
          artifactId: `artifact-held-${randomUUID()}`,
          track: "production",
          versionCode: "1",
        });
        locked();
        await held;
      });
      await acquired;

      const unrelated = await sql.begin(async (tx) => {
        await lockReleaseObjectEvidence(tx, applicationId, {
          artifactId: `artifact-unrelated-${randomUUID()}`,
          track: "production",
          versionCode: "1",
        });
        return "unrelated-locked";
      });
      expect(unrelated).toBe("unrelated-locked");

      release_();
      await holding;
    } finally {
      await holder.end({ timeout: 5 });
    }
  });
}
