import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EvidencePage from "../src/app/(operator)/applications/[applicationId]/evidence/[evidenceId]/page.js";

type EvidenceFixture = {
  id: string;
  type: "evidence";
  schemaVersion: "1.0.0";
  companyId: string;
  applicationId: string;
  createdAt: string;
  createdBy: { kind: "service"; id: string };
  traceId: string;
  causationId: null;
  correlationId: null;
  provenance: readonly { source: string; observedAt: string; method: string }[];
  source: string;
  observedAt: string;
  content: { summary: string };
  contentSha256: string;
  confidence: number;
  sensitivity: "public";
};

const { requireOperatorUser, getManyForModel, notFound } = vi.hoisted(() => ({
  requireOperatorUser: vi.fn(),
  getManyForModel: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound }));
vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({
      children,
      ...props
    }: React.AnchorHTMLAttributes<HTMLAnchorElement>) =>
      React.createElement("a", props, children),
  };
});
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternStageEvidenceStore: () => ({ getManyForModel }),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const foreignApplicationId = "22222222-2222-4222-8222-222222222222";
const evidenceId = "33333333-3333-4333-8333-333333333333";

function evidence(overrides: Partial<EvidenceFixture> = {}): EvidenceFixture {
  return {
    id: evidenceId,
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: "44444444-4444-4444-8444-444444444444",
    applicationId,
    createdAt: "2026-10-27T10:00:00.000Z",
    createdBy: { kind: "service", id: "stage-collector" },
    traceId: "55555555-5555-4555-8555-555555555555",
    causationId: null,
    correlationId: null,
    provenance: [
      {
        source: "google_play_public_listing",
        observedAt: "2026-10-27T09:59:00.000Z",
        method: "public_store_listing",
      },
    ],
    source: "google_play_public_listing",
    observedAt: "2026-10-27T09:59:00.000Z",
    content: { summary: "Public listing <script>alert(1)</script>" },
    contentSha256: "a".repeat(64),
    confidence: 1,
    sensitivity: "public",
    ...overrides,
  };
}

function page(appId = applicationId, id = evidenceId) {
  return EvidencePage({
    params: Promise.resolve({ applicationId: appId, evidenceId: id }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireOperatorUser.mockResolvedValue({ id: "operator-1" });
  getManyForModel.mockResolvedValue([evidence()]);
});

afterEach(() => vi.clearAllMocks());

describe("growth-stage evidence page", () => {
  it("authenticates before scoped current evidence lookup and renders escaped facts and provenance", async () => {
    const result = await page();
    const html = (await import("react-dom/server")).renderToStaticMarkup(
      result,
    );

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/evidence/${evidenceId}`,
    );
    expect(getManyForModel).toHaveBeenCalledWith(applicationId, [evidenceId]);
    expect(requireOperatorUser.mock.invocationCallOrder[0]!).toBeLessThan(
      getManyForModel.mock.invocationCallOrder[0]!,
    );
    expect(html).toContain("google_play_public_listing");
    expect(html).toContain("public_store_listing");
    expect(html).toContain("2026-10-27T09:59:00.000Z");
    expect(html).toContain("contentSha256");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("does not read evidence when authentication fails", async () => {
    requireOperatorUser.mockRejectedValueOnce(new Error("unauthorized"));

    await expect(page()).rejects.toThrow("unauthorized");
    expect(getManyForModel).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", []],
    ["foreign-scope", [evidence({ applicationId: foreignApplicationId })]],
  ])(
    "returns not found for %s evidence without a cross-scope fallback",
    async (_label, rows) => {
      getManyForModel.mockResolvedValueOnce(rows);

      await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
      expect(getManyForModel).toHaveBeenCalledTimes(1);
      expect(getManyForModel).toHaveBeenCalledWith(applicationId, [evidenceId]);
    },
  );
});
