import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@lantern/db";
import { buildApplicationEconomicsReport } from "@lantern/core";
import { EconomicsQuerySchema } from "@lantern/contracts";
import { createLogger } from "@lantern/observability";
import { createApp } from "../src/app.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const query = EconomicsQuerySchema.parse({
  from: "2026-10-01",
  to: "2026-10-02",
  provider: "apple-app-store-connect",
  currency: "USD",
});
function fixture(authenticated = true) {
  const result = buildApplicationEconomicsReport({
    applicationId,
    applicationName: "Test",
    query,
    now: new Date("2026-10-03T00:00:00Z"),
    observations: [],
    costs: [],
    observationsTruncated: false,
    costsTruncated: false,
  });
  const report = vi.fn(async () => result as typeof result | null);
  const sql = vi.fn(async () => {
    throw new Error("Unexpected database access");
  });
  const app = createApp({
    database: { sql } as unknown as DatabaseClient,
    applicationEconomics: { report },
    sessionResolver: async () =>
      authenticated
        ? ({
            user: {
              id: "operator",
              email: "operator@example.com",
              name: "Operator",
            },
          } as never)
        : null,
    logger: createLogger({ service: "economics-test", level: "silent" }),
    trustedOrigins: ["https://operator.example"],
  });
  return {
    app,
    report,
    result,
    sql,
    path: `/api/applications/${applicationId}/economics`,
  };
}
describe("mounted application economics API", () => {
  it("relays a normalized scoped earnings selector and refuses mismatched, missing or malformed selections", async () => {
    const f = fixture();
    const connectionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const selected = {
      ...query,
      provider: "google-play-cloud-storage" as const,
      earningsConnectionId: connectionId,
    };
    f.report.mockResolvedValueOnce({ ...f.result, query: selected });
    const response = await request(f.app)
      .get(f.path)
      .query({ ...selected, earningsConnectionId: connectionId.toUpperCase() });
    expect(response.status).toBe(200);
    expect(f.report).toHaveBeenLastCalledWith(applicationId, selected);
    f.report.mockResolvedValueOnce(null);
    expect((await request(f.app).get(f.path).query(selected)).status).toBe(404);
    for (const invalid of [
      { ...query, earningsConnectionId: connectionId },
      { ...selected, earningsConnectionId: "bad" },
      { ...selected, earningsConnectionId: [connectionId, connectionId] },
    ]) {
      expect((await request(f.app).get(f.path).query(invalid)).status).toBe(
        400,
      );
    }
    f.report.mockResolvedValueOnce(f.result);
    expect((await request(f.app).get(f.path).query(selected)).status).toBe(500);
    expect(f.sql).not.toHaveBeenCalled();
  });
  it("relays an explicit advertising binding, rejects malformed ids and hides unavailable bindings", async () => {
    const f = fixture();
    const bindingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const selected = { ...query, paidMediaBindingId: bindingId };
    f.report.mockResolvedValueOnce({
      ...f.result,
      query: selected,
      advertising: {
        ...f.result.advertising,
        selectedBindingId: bindingId,
        status: "missing",
      },
    });
    const response = await request(f.app).get(f.path).query(selected);
    expect(response.status).toBe(200);
    expect(f.report).toHaveBeenLastCalledWith(applicationId, selected);
    f.report.mockResolvedValueOnce(null);
    expect((await request(f.app).get(f.path).query(selected)).status).toBe(404);
    expect(
      (
        await request(f.app)
          .get(f.path)
          .query({ ...query, paidMediaBindingId: "invalid" })
      ).status,
    ).toBe(400);
    expect(f.report).toHaveBeenCalledTimes(2);
    expect(f.sql).not.toHaveBeenCalled();
  });
  it("treats malformed or wrong-window internal reports as server faults, not bad requests", async () => {
    const f = fixture();
    f.report.mockResolvedValueOnce({ ...f.result, costs: {} } as never);
    expect((await request(f.app).get(f.path).query(query)).status).toBe(500);
    f.report.mockResolvedValueOnce({
      ...f.result,
      query: { ...query, to: "2026-10-03" },
    });
    expect((await request(f.app).get(f.path).query(query)).status).toBe(500);
  });
  it("requires authentication before reading", async () => {
    const f = fixture(false);
    expect((await request(f.app).get(f.path).query(query)).status).toBe(401);
    expect(f.report).not.toHaveBeenCalled();
  });
  it("returns the shared scoped report without caching or mutation", async () => {
    const f = fixture();
    const response = await request(f.app).get(f.path).query(query);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual(f.result);
    expect(f.report).toHaveBeenCalledExactlyOnceWith(applicationId, query);
    expect(
      (
        await request(f.app)
          .post(f.path)
          .set("Origin", "https://operator.example")
          .send({})
      ).status,
    ).toBe(404);
    expect(f.sql).not.toHaveBeenCalled();
  });
  it.each([
    { to: "2026-10-01" },
    { currency: "EUR" },
    { from: ["2026-10-01", "2026-10-02"] },
    { applicationId: "forged" },
    { provider: "unknown" },
  ])("refuses invalid filters %j", async (change) => {
    const f = fixture();
    expect(
      (
        await request(f.app)
          .get(f.path)
          .query({ ...query, ...change })
      ).status,
    ).toBe(400);
    expect(f.report).not.toHaveBeenCalled();
  });
  it("rejects missing or invalid scope and preserves unexpected failures", async () => {
    const f = fixture();
    expect(
      (
        await request(f.app)
          .get("/api/applications/not-a-uuid/economics")
          .query(query)
      ).status,
    ).toBe(400);
    expect(f.report).not.toHaveBeenCalled();
    f.report.mockResolvedValueOnce(null);
    expect((await request(f.app).get(f.path).query(query)).status).toBe(404);
    f.report.mockRejectedValueOnce(new Error("database unavailable"));
    expect((await request(f.app).get(f.path).query(query)).status).toBe(500);
  });
  it("does not expose a reader result from another application", async () => {
    const f = fixture();
    f.report.mockResolvedValueOnce({
      ...f.result,
      applicationId:
        "22222222-2222-4222-8222-222222222222" as typeof f.result.applicationId,
    });
    const response = await request(f.app).get(f.path).query(query);
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain("22222222");
  });
});
