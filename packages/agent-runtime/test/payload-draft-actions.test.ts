import { describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import {
  PayloadDraftAdapterError,
  payloadDraftCapability,
} from "@lantern/publishing";
import {
  ExternalActionAdapterRegistry,
  registerPayloadDraftActionAdapter,
  type ExternalActionExecutionError,
} from "../src/index.js";

const action = {
  id: "66666666-6666-4666-8666-666666666666",
  applicationId: "11111111-1111-4111-8111-111111111111",
  request: {},
  idempotencyKey: "payload-draft-create-0001",
} as ExternalAction;

const context = {
  action,
  idempotencyKey: action.idempotencyKey,
  signal: AbortSignal.timeout(10_000),
};

describe("registerPayloadDraftActionAdapter", () => {
  it("exposes provider identity to the external-action runtime", async () => {
    const registry = new ExternalActionAdapterRegistry();
    const result = {
      provider: "payload" as const,
      providerDocumentId: "doc-7",
      remoteRevision: "revision-2",
      status: "draft" as const,
      contentSha256: "a".repeat(64),
      previewUrl: "http://localhost:3211/preview/learn/spore/en/article",
      previewEvidenceId: "77777777-7777-4777-8777-777777777777",
      reconciled: true,
    };
    registerPayloadDraftActionAdapter(registry, {
      execute: vi.fn(async () => result),
    });

    await expect(
      registry.resolve(payloadDraftCapability)?.execute(context),
    ).resolves.toEqual({
      response: result,
      providerReference: "doc-7",
    });
  });

  it("preserves retry and unknown-outcome semantics", async () => {
    const registry = new ExternalActionAdapterRegistry();
    registerPayloadDraftActionAdapter(registry, {
      execute: vi.fn(async () => {
        throw new PayloadDraftAdapterError(
          "Provider accepted the request but reconciliation timed out",
          "payload_outcome_unknown",
          false,
          true,
        );
      }),
    });

    const promise = registry.resolve(payloadDraftCapability)?.execute(context);
    await expect(promise).rejects.toMatchObject<
      Partial<ExternalActionExecutionError>
    >({
      code: "payload_outcome_unknown",
      retryable: false,
      outcomeUnknown: true,
    });
  });
});
