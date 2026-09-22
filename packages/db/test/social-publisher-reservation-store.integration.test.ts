import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresSocialPublisherReservationStore } from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("Social publisher reservation PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_social_reservation_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherCompanyId = "76767676-7676-4767-8767-767676767676";
  const applicationId = "77777777-7777-4777-8777-777777777777";
  const capability = "social.publication.publish.mastodon";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresSocialPublisherReservationStore;

  const insertAction = async (options: {
    status: string;
    accountIdentity: string;
    createdAt: string;
    completedAt?: string;
    companyId?: string;
  }) => {
    const id = randomUUID();
    await sql`INSERT INTO external_actions
      (application_id, id, company_id, action_type, request, idempotency_key,
       request_sha256, status, created_at, completed_at, trace_id)
      VALUES
      (${applicationId}, ${id}, ${options.companyId ?? companyId}, ${capability},
       ${sql.json({ accountIdentity: options.accountIdentity })},
       ${`social-reservation-${id}`}, ${"b".repeat(64)}, ${options.status},
       ${options.createdAt}, ${options.completedAt ?? null}, ${randomUUID()})`;
    return id;
  };

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 2, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651992)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651992)");
    }
    await sql`INSERT INTO companies (id, slug, name, status)
      VALUES (${otherCompanyId}, 'social-reservation-other', 'Other Co', 'active')`;
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'social-reservation-app', 'Social Reservation App', 'active', 1000000)`;
    store = new PostgresSocialPublisherReservationStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("returns only reserving-status actions for the exact company and account", async () => {
    await insertAction({
      status: "approved",
      accountIdentity: "acct-1",
      createdAt: "2026-09-01T00:00:00.000Z",
    });
    await insertAction({
      status: "succeeded",
      accountIdentity: "acct-1",
      createdAt: "2026-09-02T00:00:00.000Z",
      completedAt: "2026-09-02T01:00:00.000Z",
    });
    // Excluded: terminal, non-reserving status.
    await insertAction({
      status: "rejected",
      accountIdentity: "acct-1",
      createdAt: "2026-09-03T00:00:00.000Z",
    });
    // Excluded: different account.
    await insertAction({
      status: "approved",
      accountIdentity: "acct-2",
      createdAt: "2026-09-04T00:00:00.000Z",
    });
    // Excluded: different company, even with a reserving status and the same account.
    await insertAction({
      status: "approved",
      accountIdentity: "acct-1",
      createdAt: "2026-09-05T00:00:00.000Z",
      companyId: otherCompanyId,
    });

    const reservations = await store.recentReservations(companyId, "acct-1");

    expect(reservations).toHaveLength(2);
    expect(reservations.map((r) => r.status).sort()).toEqual([
      "approved",
      "succeeded",
    ]);
    const succeeded = reservations.find((r) => r.status === "succeeded");
    expect(succeeded?.request).toEqual({ accountIdentity: "acct-1" });
    expect(succeeded?.completedAt).toBe("2026-09-02T01:00:00.000Z");
    const approved = reservations.find((r) => r.status === "approved");
    expect(approved?.completedAt).toBeNull();
  });

  it("returns no reservations for an account with none", async () => {
    await expect(
      store.recentReservations(companyId, "acct-never-published"),
    ).resolves.toEqual([]);
  });

  it("serialises the lock across connections for the same account and returns the function's result", async () => {
    const accountIdentity = `acct-lock-${randomUUID()}`;
    const holder = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema}, public` },
    });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    try {
      const holderStore = new PostgresSocialPublisherReservationStore(holder);
      const holding = holderStore.withAccountReservationLock(
        companyId,
        accountIdentity,
        async () => {
          locked();
          await held;
          return "holder-done";
        },
      );
      await acquired;

      let settled = false;
      const contended = store
        .withAccountReservationLock(
          companyId,
          accountIdentity,
          async () => "contended-done",
        )
        .finally(() => {
          settled = true;
        });

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(settled).toBe(false);

      release();
      await expect(holding).resolves.toBe("holder-done");
      await expect(contended).resolves.toBe("contended-done");
    } finally {
      await holder.end({ timeout: 5 });
    }
  });

  it("does not serialise the lock across different accounts", async () => {
    const accountA = `acct-a-${randomUUID()}`;
    const accountB = `acct-b-${randomUUID()}`;
    const holder = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema}, public` },
    });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    try {
      const holderStore = new PostgresSocialPublisherReservationStore(holder);
      const holding = holderStore.withAccountReservationLock(
        companyId,
        accountA,
        async () => {
          locked();
          await held;
        },
      );
      await acquired;

      const unrelated = await store.withAccountReservationLock(
        companyId,
        accountB,
        async () => "unrelated-done",
      );
      expect(unrelated).toBe("unrelated-done");

      release();
      await holding;
    } finally {
      await holder.end({ timeout: 5 });
    }
  });

  it("releases the lock when the wrapped function throws, so the account is not left stuck", async () => {
    const accountIdentity = `acct-throws-${randomUUID()}`;
    await expect(
      store.withAccountReservationLock(companyId, accountIdentity, async () => {
        throw new Error("propose failed");
      }),
    ).rejects.toThrow("propose failed");

    await expect(
      store.withAccountReservationLock(
        companyId,
        accountIdentity,
        async () => "recovered",
      ),
    ).resolves.toBe("recovered");
  });
}
