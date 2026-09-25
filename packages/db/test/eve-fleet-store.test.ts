import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import { PostgresEveFleetStore } from "../src/index.js";

describe("PostgresEveFleetStore", () => {
  it("normalizes PostgreSQL timestamp strings at the store boundary", async () => {
    const sql = (() =>
      Promise.resolve([
        {
          key: "director",
          name: "Director",
          description: "Coordinates the fleet",
          enabled: true,
          worker_path:
            "/opt/lantern/current/apps/eve-marketing-team/agents/director",
          port: 20200,
          runtime_profile: null,
          xmpp_enabled: false,
          xmpp_jid: null,
          desired_revision: "1",
          applied_revision: null,
          last_reconcile_at: "2026-09-25 10:00:00+00",
          last_reconcile_status: null,
          last_reconcile_error: null,
          archived_at: null,
          created_at: "2026-09-25 09:00:00+00",
          updated_at: "2026-09-25 09:30:00+00",
        },
      ])) as unknown as Sql;

    await expect(new PostgresEveFleetStore(sql).list()).resolves.toEqual([
      expect.objectContaining({
        lastReconcileAt: "2026-09-25T10:00:00.000Z",
        createdAt: "2026-09-25T09:00:00.000Z",
        updatedAt: "2026-09-25T09:30:00.000Z",
      }),
    ]);
  });
});
