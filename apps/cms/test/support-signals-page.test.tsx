import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  SupportProductSignalSchema,
} from "@lantern/contracts";
import SupportSignalsPage from "../src/app/(operator)/applications/[applicationId]/support-signals/page.js";

const {
  applicationExists,
  listSignals,
  listClusters,
  listEligibleExtractionEndpoints,
  requireOperatorUser,
  notFound,
} = vi.hoisted(() => ({
  applicationExists: vi.fn(),
  listSignals: vi.fn(),
  listClusters: vi.fn(),
  listEligibleExtractionEndpoints: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("next/navigation", () => ({
  notFound,
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ applicationExists }),
  getLanternSupportProductSignalStore: () => ({ listSignals, listClusters }),
  getLanternSupportEventStore: () => ({ listEligibleExtractionEndpoints }),
}));

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const record = SupportProductSignalSchema.parse({
  id: "22222222-2222-4222-8222-222222222222",
  applicationId,
  signalKind: "bug",
  statement: "A safe proposal",
  sourceEvidenceIds: [],
  confidence: 0.8,
  extractor: { kind: "agent", id: "worker-1", revision: "r1" },
  locale: null,
  appVersion: null,
  occurredAt: {
    start: "2026-10-18T10:00:00.000Z",
    end: "2026-10-18T10:00:00.000Z",
  },
  releaseId: null,
  releaseLinked: false,
  status: "proposed",
  version: 1,
  canonicalSha256: "a".repeat(64),
  supersedesSignalId: null,
  recallBlocked: false,
  createdAt: "2026-10-18T10:00:00.000Z",
  updatedAt: "2026-10-18T10:00:00.000Z",
});
const page = () =>
  SupportSignalsPage({ params: Promise.resolve({ applicationId }) });

beforeEach(() => {
  vi.clearAllMocks();
  requireOperatorUser.mockResolvedValue({ id: "operator" });
  applicationExists.mockResolvedValue(true);
  listSignals.mockResolvedValue([record]);
  listClusters.mockResolvedValue([]);
  listEligibleExtractionEndpoints.mockResolvedValue([]);
});

describe("support signals page", () => {
  it("authenticates before checking scope and loads the bounded scoped projection", async () => {
    const element = await page();
    const markup = renderToStaticMarkup(element);
    expect(markup).toContain("A safe proposal");
    expect(requireOperatorUser.mock.invocationCallOrder[0]!).toBeLessThan(
      applicationExists.mock.invocationCallOrder[0]!,
    );
    expect(applicationExists.mock.invocationCallOrder[0]!).toBeLessThan(
      listSignals.mock.invocationCallOrder[0]!,
    );
    expect(listSignals).toHaveBeenCalledWith(applicationId);
    expect(listClusters).toHaveBeenCalledWith(applicationId);
    expect(applicationExists.mock.invocationCallOrder[0]!).toBeLessThan(
      listClusters.mock.invocationCallOrder[0]!,
    );
    expect(listEligibleExtractionEndpoints).toHaveBeenCalledWith(applicationId);
    expect(markup).toContain("No eligible Chatwoot inbox is available");
  });

  it("does not read when unauthenticated or when the application is absent", async () => {
    requireOperatorUser.mockRejectedValueOnce(new Error("unauthorized"));
    await expect(page()).rejects.toThrow("unauthorized");
    expect(applicationExists).not.toHaveBeenCalled();
    expect(listSignals).not.toHaveBeenCalled();
    expect(listClusters).not.toHaveBeenCalled();
    expect(listEligibleExtractionEndpoints).not.toHaveBeenCalled();

    applicationExists.mockResolvedValueOnce(false);
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(listSignals).not.toHaveBeenCalled();
    expect(listEligibleExtractionEndpoints).not.toHaveBeenCalled();
  });
});
