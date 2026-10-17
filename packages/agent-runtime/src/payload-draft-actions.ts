import {
  PayloadDraftAdapterError,
  payloadDraftCapability,
  type PayloadDraftAdapter,
} from "@lantern/publishing";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

export function registerPayloadDraftActionAdapter(
  registry: ExternalActionAdapterRegistry,
  adapter: Pick<PayloadDraftAdapter, "execute">,
): void {
  const externalAdapter: ExternalActionAdapter = {
    execute: async (context) => {
      try {
        const result = await adapter.execute(context);
        return {
          response: result,
          providerReference: result.providerDocumentId,
        };
      } catch (error) {
        if (error instanceof PayloadDraftAdapterError) {
          throw new ExternalActionExecutionError(
            error.message,
            error.code,
            error.retryable,
            error.outcomeUnknown,
            { cause: error },
          );
        }
        throw error;
      }
    },
  };
  registry.register(payloadDraftCapability, externalAdapter, {
    policyAdmission: "approval_only",
  });
}
