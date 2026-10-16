import { describe, it, expect, vi } from "vitest";
import { ExternalActionNotFoundError } from "@lantern/db";
import {
  PayloadPublicationRecordSchema,
  type PayloadPublicationRecord,
} from "@lantern/contracts";
import { PayloadActionReadService } from "../src/payload-action-read-service.js";
import { payloadActionDetailFixture } from "../../../test-support/payload-action-detail-fixture.js";

function fixture() {
  const f = payloadActionDetailFixture();
  const get = vi.fn(async () => f.action);
  const getMutationReceipt = vi.fn(async () => f.detail.receipt);
  const getByAction = vi.fn(
    async (): Promise<PayloadPublicationRecord | null> => null,
  );
  return {
    ...f,
    get,
    getMutationReceipt,
    getByAction,
    service: new PayloadActionReadService(
      { get },
      { getMutationReceipt, getByAction },
    ),
  };
}
describe("Payload action read projection", () => {
  it("retains the original receipt when a final publication is recorded and action status advances", async () => {
    const f = fixture();
    f.get.mockResolvedValueOnce({ ...f.action, status: "succeeded" });
    const publication = PayloadPublicationRecordSchema.parse({
      id: f.action.id,
      applicationId: f.action.applicationId,
      actionId: f.action.id,
      draftId: f.action.id,
      operation: "unpublish",
      status: "draft",
      providerDocumentId: "page-1",
      remoteRevision: "revision-2",
      canonicalUrl: f.request.canonicalUrl,
      evidenceId: f.action.id,
      variantId: null,
      compensatesActionId: null,
      occurredAt: "2026-10-15T02:00:00Z",
    });
    f.getByAction.mockResolvedValueOnce(publication);
    expect(await f.service.get(f.action.applicationId, f.action.id)).toEqual({
      ...f.detail,
      currentStatus: "succeeded",
      publicationRecorded: true,
    });
    for (const key of [
      "applicationId",
      "actionId",
      "operation",
      "canonicalUrl",
      "status",
    ] as const) {
      f.getByAction.mockResolvedValueOnce({
        ...publication,
        [key]:
          key === "operation"
            ? "publish"
            : key === "status"
              ? "published"
              : key === "canonicalUrl"
                ? "https://foreign.test/"
                : "44444444-4444-4444-8444-444444444444",
      });
      await expect(
        f.service.get(f.action.applicationId, f.action.id),
      ).rejects.toThrow("publication identity");
    }
  });
  it("refuses a missing action without consulting receipt storage", async () => {
    const f = fixture();
    const service = new PayloadActionReadService({ get: async () => null }, f);
    await expect(
      service.get(f.action.applicationId, f.action.id),
    ).rejects.toBeInstanceOf(ExternalActionNotFoundError);
    expect(f.getMutationReceipt).not.toHaveBeenCalled();
  });
  it("returns bounded historical metadata without request/body or execution authority", async () => {
    const f = fixture();
    expect(
      await f.service.get(f.action.applicationId.toUpperCase(), f.action.id),
    ).toEqual(f.detail);
    expect(f.get).toHaveBeenCalledWith(f.action.applicationId, f.action.id);
    f.getMutationReceipt.mockResolvedValueOnce(null);
    expect(await f.service.get(f.action.applicationId, f.action.id)).toEqual({
      ...f.detail,
      receipt: null,
    });
  });
  it.each([
    "applicationId",
    "actionId",
    "companyId",
    "requestSha256",
    "operation",
    "status",
    "canonicalUrl",
  ])("refuses conflicting receipt %s", async (key) => {
    const f = fixture();
    f.getMutationReceipt.mockResolvedValueOnce({
      ...f.detail.receipt!,
      [key]: key === "requestSha256" ? "f".repeat(64) : "invalid",
    });
    await expect(
      f.service.get(f.action.applicationId, f.action.id),
    ).rejects.toThrow();
  });
  it.each(["applicationId", "id", "capability"])(
    "refuses foreign or unsupported action %s before reading receipt",
    async (key) => {
      const f = fixture();
      f.get.mockResolvedValueOnce({
        ...f.action,
        [key]: "44444444-4444-4444-8444-444444444444",
      });
      await expect(
        f.service.get(f.action.applicationId, f.action.id),
      ).rejects.toBeInstanceOf(ExternalActionNotFoundError);
      expect(f.getMutationReceipt).not.toHaveBeenCalled();
    },
  );
  it("refuses corrupted action request and propagates unavailable evidence", async () => {
    const f = fixture();
    f.get.mockResolvedValueOnce({ ...f.action, requestSha256: "f".repeat(64) });
    await expect(
      f.service.get(f.action.applicationId, f.action.id),
    ).rejects.toThrow("request identity");
    f.getMutationReceipt.mockRejectedValueOnce(new Error("read unavailable"));
    await expect(
      f.service.get(f.action.applicationId, f.action.id),
    ).rejects.toThrow("read unavailable");
  });
});
