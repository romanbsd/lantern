import {
  CustomerVoiceEvidenceContentSchema,
  productFeedbackProvider,
  type CustomerVoiceEvidenceContent,
  type ProductFeedbackSubmissionInput,
} from "@lantern/contracts";
import { redactCustomerText } from "./customer-voice.js";

export function productFeedbackEvidenceContent(
  input: ProductFeedbackSubmissionInput,
  externalKeySha256: string,
): CustomerVoiceEvidenceContent {
  const redacted = redactCustomerText(input.text);
  return CustomerVoiceEvidenceContentSchema.parse({
    kind: "customer_voice",
    schemaVersion: "1.0.0",
    sourceKind: "feedback",
    provider: productFeedbackProvider,
    externalKeySha256,
    lifecycle: "active",
    rating: null,
    locale: input.locale,
    text: redacted.text,
    redactions: redacted.redactions,
    untrusted: true,
  });
}
