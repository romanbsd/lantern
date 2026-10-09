import { describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../test-support/database-url.js";
import { withValidationDatabaseLock } from "../development-validation.mjs";
import postgres from "postgres";
import { randomBytes } from "node:crypto";

const url = databaseUrlForTests();
describe.skipIf(!url)("validation database ownership", () => {
  it("refuses another connection's gate, releases on success and releases on failure", async () => {
    if (!url) throw new Error("A guarded disposable database is required");
    // The parent gate owns the main fixture database; test contention in our
    // own empty database rather than attempting to reenter that parent's lock.
    const admin = postgres(url, { max: 1, prepare: false });
    const name = `lantern_validation_lock_test_${randomBytes(6).toString("hex")}`;
    const isolated = new URL(url);
    isolated.pathname = `/${name}`;
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    try {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = withValidationDatabaseLock(
        isolated.toString(),
        async () => {
          entered();
          await waiting;
        },
      );
      await started;
      try {
        await expect(
          withValidationDatabaseLock(
            isolated.toString(),
            async () => undefined,
          ),
        ).rejects.toThrow(/Another validation/);
      } finally {
        release();
        await first;
      }
      await expect(
        withValidationDatabaseLock(isolated.toString(), async () => {
          throw new Error("fixture failure");
        }),
      ).rejects.toThrow("fixture failure");
      await expect(
        withValidationDatabaseLock(isolated.toString(), async () => "released"),
      ).resolves.toBe("released");
    } finally {
      try {
        await admin.unsafe(`DROP DATABASE "${name}"`);
      } finally {
        await admin.end();
      }
    }
  });
});
