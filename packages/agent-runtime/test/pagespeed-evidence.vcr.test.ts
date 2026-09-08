import type { Evidence, Run } from "@lantern/company-model";
import { PageSpeedCollector } from "@lantern/adapters";
import { canonicalSha256 } from "@lantern/db";
import { describe, expect, it } from "vitest";
import {
  pageSpeedVcrApiKey,
  withPageSpeedVcr,
} from "../../adapters/test/support/pagespeed-vcr.js";
import {
  createPageSpeedEvidenceHandler,
  type EvidenceCollectionStore,
} from "../src/evidence-collection.js";

const run: Run = {
  id: "22222222-2222-4222-8222-222222222222",
  type: "run",
  schemaVersion: "1.0.0",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-09-08T08:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "analyst",
  capability: "evidence.collect.pagespeed",
  status: "queued",
  input: { strategy: "mobile" },
  parentRunId: null,
  startedAt: null,
  completedAt: null,
  output: null,
  error: null,
};

describe(
  "PageSpeed recorded evidence integration",
  { concurrent: false },
  () => {
    it("persists normalized provider output as immutable scoped evidence", async () => {
      const records: Evidence[] = [];
      const handler = createPageSpeedEvidenceHandler({
        collector: new PageSpeedCollector(pageSpeedVcrApiKey()),
        evidenceStore: inMemoryStore(records),
        loadTarget: async () => ({
          companyId: run.companyId,
          status: "active",
          publicHost: "example.com",
        }),
        now: () => new Date("2026-09-08T08:05:00Z"),
      });

      const output = await withPageSpeedVcr(() =>
        handler({
          run,
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        }),
      );

      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        companyId: run.companyId,
        applicationId: run.applicationId,
        source: "google-pagespeed-insights",
        causationId: run.id,
        createdBy: { kind: "service", id: "pagespeed-collector" },
        content: {
          provider: "google-pagespeed-insights",
          url: "https://example.com/",
          strategy: "mobile",
        },
      });
      expect(records[0]?.contentSha256).toBe(
        canonicalSha256(records[0]?.content),
      );
      expect(output).toMatchObject({
        evidenceId: records[0]?.id,
        reused: false,
      });
    }, 45_000);
  },
);

function inMemoryStore(records: Evidence[]): EvidenceCollectionStore {
  return {
    get: async (applicationId, id) =>
      records.find(
        (evidence) =>
          evidence.applicationId === applicationId && evidence.id === id,
      ) ?? null,
    record: async (evidence) => {
      records.push(evidence);
      return evidence;
    },
  };
}
