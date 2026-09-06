import { describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  PayloadPublicationAdapterError,
  payloadPublicationCapability,
} from "@lantern/publishing";
import {
  ExternalActionAdapterRegistry,
  registerPayloadPublicationActionAdapter,
  type ExternalActionExecutionError,
} from "../src/index.js";

const action = {
  id: "66666666-6666-4666-8666-666666666666",
  applicationId: "11111111-1111-4111-8111-111111111111",
  request: {},
  idempotencyKey: "payload-publication-publish-0001",
} as ExternalAction;

describe("registerPayloadPublicationActionAdapter", () => {
  it("exposes the provider result and preserves reconciliation semantics", async () => {
    const registry = new ExternalActionAdapterRegistry();
    registerPayloadPublicationActionAdapter(registry, {
      execute: vi.fn(async () => ({
        provider: "payload" as const,
        providerDocumentId: "page-1",
        remoteRevision: "revision-2",
        status: "published" as const,
        canonicalUrl: "https://content.example.test/learn/page",
        publicationEvidenceId: "77777777-7777-4777-8777-777777777777",
        delivery: null,
        pageSpeed: null,
        pageSpeedStatus: "not_configured" as const,
        reconciled: true,
      })),
    });
    await expect(
      registry.resolve(payloadPublicationCapability)?.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).resolves.toMatchObject({ providerReference: "page-1" });

    const secondRegistry = new ExternalActionAdapterRegistry();
    registerPayloadPublicationActionAdapter(secondRegistry, {
      execute: vi.fn(async () => {
        throw new PayloadPublicationAdapterError(
          "Outcome unknown",
          "payload_publication_reconciliation_failed",
          false,
          true,
        );
      }),
    });
    await expect(
      secondRegistry.resolve(payloadPublicationCapability)?.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: AbortSignal.timeout(10_000),
      }),
    ).rejects.toMatchObject<Partial<ExternalActionExecutionError>>({
      code: "payload_publication_reconciliation_failed",
      outcomeUnknown: true,
    });
  });
});
