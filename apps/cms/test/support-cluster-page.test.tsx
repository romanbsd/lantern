import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  SupportProductClusterSchema,
} from "@lantern/contracts";
import SupportClusterPage from "../src/app/(operator)/applications/[applicationId]/support-signals/[clusterId]/page.js";

const {
  applicationExists,
  getCluster,
  materialization,
  requireOperatorUser,
  notFound,
} = vi.hoisted(() => ({
  applicationExists: vi.fn(),
  getCluster: vi.fn(),
  materialization: vi.fn(),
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
  getLanternSupportProductSignalStore: () => ({ getCluster, materialization }),
}));
const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const clusterId = "33333333-3333-4333-8333-333333333333";
const cluster = SupportProductClusterSchema.parse({
  id: clusterId,
  applicationId,
  signalKind: "bug",
  title: "Export failure",
  summary: "The export fails",
  memberSignalIds: ["22222222-2222-4222-8222-222222222222"],
  sourceEvidenceIds: [],
  version: 1,
  status: "proposed",
  firstSeenAt: "2026-10-20T00:00:00Z",
  lastSeenAt: "2026-10-20T00:00:00Z",
  distinctSourceCount: 1,
  locale: null,
  appVersion: null,
  canonicalSha256: "b".repeat(64),
  extractor: { kind: "human", id: "operator", revision: "v1" },
  recallBlocked: false,
  createdAt: "2026-10-20T00:00:00Z",
  validatedAt: null,
});
const page = () =>
  SupportClusterPage({ params: Promise.resolve({ applicationId, clusterId }) });
beforeEach(() => {
  vi.clearAllMocks();
  requireOperatorUser.mockResolvedValue({ id: "operator" });
  applicationExists.mockResolvedValue(true);
  getCluster.mockResolvedValue(cluster);
  materialization.mockResolvedValue(null);
});
describe("support cluster detail page", () => {
  it("authenticates, checks app existence, then loads exactly the selected scoped cluster and receipt", async () => {
    const markup = renderToStaticMarkup(await page());
    expect(markup).toContain("Export failure");
    expect(requireOperatorUser.mock.invocationCallOrder[0]!).toBeLessThan(
      applicationExists.mock.invocationCallOrder[0]!,
    );
    expect(applicationExists.mock.invocationCallOrder[0]!).toBeLessThan(
      getCluster.mock.invocationCallOrder[0]!,
    );
    expect(getCluster).toHaveBeenCalledWith(applicationId, clusterId);
    expect(materialization).toHaveBeenCalledWith(applicationId, clusterId);
  });
  it("does not query a cluster when auth or application scope fails", async () => {
    requireOperatorUser.mockRejectedValueOnce(new Error("unauthorized"));
    await expect(page()).rejects.toThrow("unauthorized");
    expect(applicationExists).not.toHaveBeenCalled();
    expect(getCluster).not.toHaveBeenCalled();
    applicationExists.mockResolvedValueOnce(false);
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(getCluster).not.toHaveBeenCalled();
    expect(materialization).not.toHaveBeenCalled();
  });
});
