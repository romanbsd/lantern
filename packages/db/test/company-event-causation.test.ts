import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";
import {
  insertCompanyEvent,
  type CompanyEventInput,
} from "../src/company-event-store.js";

const event: CompanyEventInput = {
  companyId: "11111111-1111-4111-8111-111111111111",
  applicationId: "22222222-2222-4222-8222-222222222222",
  runId: "33333333-3333-4333-8333-333333333333",
  eventType: "test.event",
  aggregateType: "evidence",
  aggregateId: "44444444-4444-4444-8444-444444444444",
  idempotencyKey: "fixture",
  payload: {},
};
describe("company event causation hints", () => {
  it("refuses ambiguous run association before any database write", async () => {
    const sql = vi.fn() as unknown as Sql;
    for (const hint of [event.runId!, event.applicationId!])
      await expect(
        insertCompanyEvent(sql, event, { runCausationId: hint }),
      ).rejects.toThrow("mutually exclusive");
    expect(sql).not.toHaveBeenCalled();
  });
});
