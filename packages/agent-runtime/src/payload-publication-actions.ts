import {
  PayloadPublicationAdapterError,
  payloadPublicationCapability,
  type PayloadPublicationAdapter,
} from "@lantern/publishing";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

export function registerPayloadPublicationActionAdapter(
  registry: ExternalActionAdapterRegistry,
  adapter: Pick<PayloadPublicationAdapter, "execute">,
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
        if (error instanceof PayloadPublicationAdapterError) {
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
  registry.register(payloadPublicationCapability, externalAdapter, {
    policyAdmission: "approval_only",
  });
}
