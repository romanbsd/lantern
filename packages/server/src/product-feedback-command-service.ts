import {
  ApplicationIdSchema,
  type CustomerVoicePrivacyRequest,
  CustomerVoicePrivacyRequestSchema,
  ProductFeedbackSubmissionInputSchema,
  ProductFeedbackTriageInputSchema,
  type ProductFeedbackSubmissionInput,
  type ProductFeedbackTriageInput,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  CustomerVoicePrivacyResult,
  ProductFeedbackStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { missingApplication } from "./operator-command-helpers.js";
import type { CustomerVoicePrivacyCommands } from "./operator-command-types.js";

export class ProductFeedbackCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly audit: AuditRecorder,
    private readonly productFeedback?: ProductFeedbackStore,
    private readonly customerVoicePrivacy?: CustomerVoicePrivacyCommands,
  ) {}

  async applyCustomerVoicePrivacyRequest(
    applicationId: string,
    rawRequest: CustomerVoicePrivacyRequest,
    actorId: string,
  ): Promise<CustomerVoicePrivacyResult> {
    if (!this.customerVoicePrivacy)
      throw new Error("Customer voice privacy actions are unavailable");
    const request = CustomerVoicePrivacyRequestSchema.parse(rawRequest);
    const scopedApplicationId = ApplicationIdSchema.parse(applicationId);
    const companyId = await this.applications.companyId(scopedApplicationId);
    if (!companyId) throw missingApplication(applicationId);
    const result = await this.customerVoicePrivacy.requestPrivacyAction({
      companyId,
      applicationId: scopedApplicationId,
      request,
      requestedBy: actorId,
    });
    await this.audit({
      eventType: "evidence.customer_voice.privacy_applied",
      message: `Customer voice ${request.action} request applied`,
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: request.requestId,
        action: request.action,
        targetEvidenceId: request.evidenceId,
        tombstoneEvidenceId: result.tombstoneEvidenceId,
        invalidatedMemoryCount: result.invalidatedMemoryCount,
      },
    });
    return result;
  }
  async submitProductFeedback(
    applicationId: string,
    rawInput: ProductFeedbackSubmissionInput,
    actorId: string,
  ) {
    if (!this.productFeedback)
      throw new Error("Product feedback intake is unavailable");
    const input = ProductFeedbackSubmissionInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(
      ApplicationIdSchema.parse(applicationId),
    );
    if (!companyId) throw missingApplication(applicationId);
    const result = await this.productFeedback.submit(
      applicationId,
      input,
      actorId,
    );
    await this.audit({
      eventType: "product_feedback.submitted",
      message: "Product feedback recorded as immutable customer-voice evidence",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        feedbackId: result.id,
        evidenceId: result.currentEvidenceId,
        category: result.category,
        platform: result.platform,
        redactions: result.redactions,
      },
    });
    return result;
  }
  async triageProductFeedback(
    applicationId: string,
    feedbackId: string,
    rawInput: ProductFeedbackTriageInput,
    actorId: string,
  ) {
    if (!this.productFeedback)
      throw new Error("Product feedback triage is unavailable");
    const input = ProductFeedbackTriageInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(
      ApplicationIdSchema.parse(applicationId),
    );
    if (!companyId) throw missingApplication(applicationId);
    const result = await this.productFeedback.triage(
      applicationId,
      feedbackId,
      input,
      actorId,
    );
    await this.audit({
      eventType: "product_feedback.triaged",
      message: "Product feedback triage state changed",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        feedbackId: result.id,
        status: result.status,
        priority: result.priority,
        version: result.version,
      },
    });
    return result;
  }
}
