import {
  parseCompanyDefinition,
  type ExternalAction,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  AsoConnectPublicationActionRequestSchema,
  AsoConnectPublicationProposalInputSchema,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectMetadataReadScope,
  asoConnectMetadataWriteScope,
  asoConnectPublicationCapability,
  asoConnectProvider,
  asoConnectValidationScope,
  GooglePlayPublicationActionRequestSchema,
  GooglePlayPublicationProposalInputSchema,
  googlePlayEditCommitScope,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  SocialPublicationActionRequestSchema,
  SocialPublicationProposalInputSchema,
  mastodonAccountsReadScope,
  mastodonAdapterRevision,
  mastodonPublicationCapability,
  mastodonProvider,
  mastodonStatusesReadScope,
  mastodonStatusesWriteScope,
  GooglePlayReleaseSubmissionActionRequestSchema,
  GooglePlayReleaseSubmissionProposalInputSchema,
  googlePlayBundleUploadScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
  GooglePlayOpenTestingActionRequestSchema,
  GooglePlayOpenTestingProposalInputSchema,
  googlePlayOpenTestingPromotionCapability,
  googlePlayPublisherScope,
  parseGooglePlayAccountIdentity,
  PayloadDraftMutationInputSchema,
  type PayloadDraftMutationInput,
  PayloadPublicationMutationInputSchema,
  type PayloadPublicationMutationInput,
  LifecycleAudienceDryRunEvidenceContentSchema,
  LifecycleDeliveryProposalInputSchema,
  lifecycleDeliveryCapability,
  lifecycleDeliveryOperationKey,
  lifecycleDeliveryPauseCapability,
  type LifecycleDeliveryActionRequest,
  type LifecycleDeliveryIssue,
  type LifecycleDeliveryPreview,
  type LifecycleDeliveryProposalInput,
  type AsoConnectPublicationProposalInput,
  type GooglePlayPublicationProposalInput,
  type SocialPublicationProposalInput,
  type GooglePlayReleaseSubmissionProposalInput,
  type GooglePlayOpenTestingProposalInput,
  type OperatorApplication,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  type ApplicationStore,
  type CampaignStore,
  type IntegrationConnectionStore,
  type SocialPublisherReservationStore,
  type StoreListingStore,
  type SocialExportStore,
  type ReleaseArtifactStore,
  ReleaseArtifactNotFoundError,
  canonicalSha256,
  type PostgresEvidenceStore,
  type LifecycleDeliveryStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { mastodonRenderedStatusLength } from "@lantern/agent-runtime";
import {
  buildLifecycleDeliveryActionRequest,
  DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY,
  evaluateLifecycleDeliveryPreview,
  evaluateReleaseCampaignReadiness,
  evaluateSocialPublishFrequency,
  socialConstraintPack,
  socialScheduleBeforeDeliverableDue,
  socialScheduleOutsideCampaignWindow,
  type LifecycleDeliveryAudienceState,
  type LifecycleDeliveryConnectionState,
} from "@lantern/core";
import { createHash, randomUUID } from "node:crypto";
import type {
  PayloadDraftService,
  PayloadPublicationService,
} from "@lantern/publishing";
import type { ExternalActionCommandStore } from "./operator-command-types.js";
import {
  findExternalActionReplay,
  proposeAndAuditExternalAction,
} from "./external-action-proposal.js";

function missingApplication(applicationId: string): ApplicationNotFoundError {
  return new ApplicationNotFoundError(`Application ${applicationId} not found`);
}

function safeGooglePlayPackage(accountIdentity: string): string | null {
  try {
    return parseGooglePlayAccountIdentity(accountIdentity).packageName;
  } catch {
    return null;
  }
}

const SOCIAL_PUBLISH_UNRESOLVED_STATUSES = new Set([
  "pending_approval",
  "approved",
  "executing",
  "reconciling",
]);

export class LifecycleDeliveryNotReadyError extends Error {
  override readonly name = "LifecycleDeliveryNotReadyError";

  constructor(
    message: string,
    readonly issues: readonly LifecycleDeliveryIssue[],
  ) {
    super(message);
  }
}

export class ExternalActionProposalService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly externalActions: ExternalActionCommandStore,
    private readonly audit: AuditRecorder,
    private readonly integrationConnections?: IntegrationConnectionStore,
    private readonly storeListings?: Pick<
      StoreListingStore,
      "requireCurrentProposal"
    >,
    private readonly socialExports?: SocialExportStore,
    private readonly socialPublisherReservations?: SocialPublisherReservationStore,
    private readonly payloadDrafts?: Pick<PayloadDraftService, "propose">,
    private readonly payloadPublications?: Pick<
      PayloadPublicationService,
      "propose"
    >,
    private readonly releaseArtifacts?: Pick<ReleaseArtifactStore, "get">,
    private readonly lifecycleDelivery?: LifecycleDeliveryStore,
    private readonly lifecycleEngagementEvidence?: Pick<
      PostgresEvidenceStore,
      "record" | "get"
    >,
    private readonly campaigns?: CampaignStore,
  ) {}

  private campaignStore(): CampaignStore {
    if (!this.campaigns) throw new Error("Campaign planning is not configured");
    return this.campaigns;
  }

  private lifecycleDeliveryStore(): LifecycleDeliveryStore {
    if (!this.lifecycleDelivery)
      throw new Error("Lifecycle delivery is unavailable");
    return this.lifecycleDelivery;
  }

  private integrationStore(): IntegrationConnectionStore {
    if (!this.integrationConnections)
      throw new Error("Integration connections are unavailable");
    return this.integrationConnections;
  }

  private socialExportStore(): SocialExportStore {
    if (!this.socialExports)
      throw new Error("Social export packages are unavailable");
    return this.socialExports;
  }

  private socialPublisherReservationStore(): SocialPublisherReservationStore {
    if (!this.socialPublisherReservations) {
      throw new Error("Social publisher reservations are unavailable");
    }
    return this.socialPublisherReservations;
  }

  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    return application;
  }

  async proposePayloadDraft(
    rawApplicationId: string,
    rawMutation: PayloadDraftMutationInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.payloadDrafts)
      throw new Error("Payload content drafts are unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const mutation = PayloadDraftMutationInputSchema.parse(rawMutation);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    const action = await this.payloadDrafts.propose({
      companyId,
      applicationId,
      applicationSlug: application.slug,
      mutation,
      actorId,
    });
    await this.audit({
      eventType: "payload.content_draft.proposed",
      message: `Payload content draft ${mutation.operation} proposed`,
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: action.id,
        approvalId: action.approvalId,
        assetId: mutation.assetId,
        operation: mutation.operation,
        requestSha256: action.requestSha256,
      },
    });
    return action;
  }

  async proposePayloadPublication(
    rawApplicationId: string,
    rawMutation: PayloadPublicationMutationInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.payloadPublications)
      throw new Error("Payload publication is unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const mutation = PayloadPublicationMutationInputSchema.parse(rawMutation);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    const action = await this.payloadPublications.propose({
      companyId,
      applicationId,
      applicationSlug: application.slug,
      mutation,
      actorId,
    });
    await this.audit({
      eventType: "payload.publication.proposed",
      message: `Payload ${mutation.operation} proposed`,
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: action.id,
        approvalId: action.approvalId,
        assetId: mutation.assetId,
        operation: mutation.operation,
        scheduledFor: mutation.scheduledFor,
        compensatesActionId: mutation.compensatesActionId,
        requestSha256: action.requestSha256,
      },
    });
    return action;
  }

  async proposeAsoConnectPublication(
    rawApplicationId: string,
    rawInput: AsoConnectPublicationProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.storeListings) {
      throw new Error("Store listing publication is unavailable");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = AsoConnectPublicationProposalInputSchema.parse(rawInput);
    const [application, connection, proposal, companyId] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.storeListings.requireCurrentProposal(
        applicationId,
        input.proposalId,
      ),
      this.applications.companyId(applicationId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    const bundleId = application.configuration.packageIdentifiers.iosBundleId;
    const appleAppId = application.configuration.stores.appleAppId;
    if (
      application.status !== "active" ||
      !application.controls.externalActionsEnabled ||
      !application.controls.publishingEnabled ||
      !bundleId ||
      !appleAppId ||
      proposal.platform !== "apple_app_store" ||
      proposal.applicationId !== applicationId ||
      proposal.externalAppId !== appleAppId ||
      canonicalSha256(proposal.targetContent) !==
        proposal.targetContentSha256 ||
      connection.provider !== asoConnectProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.accountIdentity !== asoConnectAccountIdentity(bundleId) ||
      connection.manifestRevision !== asoConnectAdapterRevision ||
      !connection.capabilities.includes(asoConnectPublicationCapability) ||
      !connection.grantedScopes.includes(asoConnectValidationScope) ||
      !connection.grantedScopes.includes(asoConnectMetadataReadScope) ||
      !connection.grantedScopes.includes(asoConnectMetadataWriteScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot publish application-scoped App Store metadata",
      );
    }

    const request = AsoConnectPublicationActionRequestSchema.parse({
      connectionId: connection.id,
      bundleId,
      proposal,
      previewDiff: proposal.diff,
    });
    const requestSha256 = canonicalSha256(request);
    const now = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: proposal.id,
      correlationId: proposal.id,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt: now,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: asoConnectPublicationCapability,
      riskClass: 2,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey: `aso-connect-publication:${connection.id}:${input.requestId}`,
      approvalId: randomUUID(),
      providerReference: null,
    });
    return proposeAndAuditExternalAction({
      externalActions: this.externalActions,
      audit: this.audit,
      action,
      auditEventType: "aso_connect.publication_proposed",
      auditMessage: "ASO Connect metadata publication proposed",
      companyId: connection.companyId,
      applicationId,
      actorId,
      auditMetadata: (stored) => ({
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        proposalId: proposal.id,
        proposalContentSha256: proposal.targetContentSha256,
        requestSha256: stored.requestSha256,
      }),
    });
  }

  async proposeSocialPublication(
    rawApplicationId: string,
    rawInput: SocialPublicationProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = SocialPublicationProposalInputSchema.parse(rawInput);
    const [application, connection, revision, companyId] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.socialExportStore().getRevision(
        applicationId,
        input.packageId,
        input.revision,
      ),
      this.applications.companyId(applicationId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }

    // Hashed, not interpolated directly: SocialPublicationProposalInputSchema
    // accepts requestId up to 200 chars, but connectionId + requestId
    // concatenated can exceed the stored ExternalAction idempotencyKey's own
    // 200-char schema limit, which would wrongly reject an otherwise-valid
    // proposal. Hashing keeps the key's length fixed regardless of input size
    // while staying deterministic per (connection, requestId) pair.
    const idempotencyKey = `social-publication:${canonicalSha256({ connectionId: connection.id, requestId: input.requestId })}`;

    // Resolved from the caller-controlled connectionId + requestId alone, so
    // this lookup never depends on the connection's own mutable fields (e.g.
    // accountIdentity changing after a reconnect). A genuine retry must
    // short-circuit straight to the already-stored action before any of the
    // mutable-state gating below runs, and before a *new* request — pinned
    // to whatever the connection's accountIdentity happens to be right now —
    // gets built and handed to propose(), which would otherwise reject the
    // retry as an idempotency-key conflict instead of returning what the
    // first call already produced.
    // Only fields the caller actually controls decide whether a stored
    // action is the same logical request; accountIdentity is server-derived
    // and excluded on purpose.
    const isSameRequest = (candidate: ExternalAction): boolean => {
      const parsed = SocialPublicationActionRequestSchema.safeParse(
        candidate.request,
      );
      return (
        parsed.success &&
        parsed.data.connectionId === connection.id &&
        parsed.data.packageId === input.packageId &&
        parsed.data.revision.revision === input.revision &&
        parsed.data.scheduledAt === input.scheduledAt
      );
    };

    const existingByIdempotencyKey = await findExternalActionReplay({
      externalActions: this.externalActions,
      applicationId,
      capability: mastodonPublicationCapability,
      idempotencyKey,
      isSameRequest,
    });
    if (existingByIdempotencyKey) {
      return existingByIdempotencyKey;
    }

    const request = SocialPublicationActionRequestSchema.parse({
      connectionId: connection.id,
      accountIdentity: connection.accountIdentity,
      packageId: input.packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: input.scheduledAt,
    });
    const requestSha256 = canonicalSha256(request);

    if (
      application.status !== "active" ||
      !application.controls.externalActionsEnabled ||
      !application.controls.publishingEnabled ||
      revision.applicationId !== applicationId ||
      connection.provider !== mastodonProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      connection.manifestRevision !== mastodonAdapterRevision ||
      !connection.secretRef ||
      !connection.capabilities.includes(mastodonPublicationCapability) ||
      !connection.grantedScopes.includes(mastodonAccountsReadScope) ||
      !connection.grantedScopes.includes(mastodonStatusesReadScope) ||
      !connection.grantedScopes.includes(mastodonStatusesWriteScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot publish official Mastodon posts for this application",
      );
    }
    // revision.accountRef is the operator-facing account label the package
    // was authored and approved for (surfaced in the approval preview as
    // "Account: <ref>" — see packages/core/src/social-exports.ts). Nothing
    // upstream ties that label to a specific connection, so without this
    // check any healthy Mastodon connection on the application could
    // publish a revision prepared for a different account. Pin it to the
    // connection's own operator-assigned label.
    if (
      revision.accountRef !== null &&
      revision.accountRef !== connection.displayName
    ) {
      throw new IntegrationConnectionStateError(
        "Connection account does not match the package's approved account",
      );
    }

    // revision.scheduledAt is the schedule baked into the approved package
    // content itself. If it's set, this proposal must carry that exact
    // schedule through: silently accepting a caller-omitted (null) or
    // different scheduledAt here would let the execution-time binding
    // check (which only enforces schedule drift when scheduledAt is
    // non-null) treat the publication as immediately executable, bypassing
    // the schedule the package was authored and approved against.
    if (revision.scheduledAt !== null) {
      if (input.scheduledAt !== revision.scheduledAt) {
        throw new IntegrationConnectionStateError(
          "Requested schedule does not match the package's approved schedule",
        );
      }
    } else if (input.scheduledAt !== null) {
      // The package itself was approved unscheduled, so nothing upstream
      // has checked this caller-supplied schedule against the campaign
      // window or deliverable due date the way package creation does
      // (see validateSocialExportPackage). Without this, an approved but
      // unscheduled post could be scheduled before its deliverable is due
      // or after the campaign window — the execution-time check only
      // enforces drift once a schedule already exists.
      const campaignSnapshot =
        await this.campaignStore().snapshot(applicationId);
      const campaign = campaignSnapshot.campaigns.find(
        (candidate) => candidate.id === revision.campaignId,
      );
      const deliverable = campaign?.deliverables.find(
        (candidate) => candidate.id === revision.deliverableId,
      );
      if (
        !campaign ||
        !deliverable ||
        socialScheduleOutsideCampaignWindow(input.scheduledAt, campaign) ||
        socialScheduleBeforeDeliverableDue(input.scheduledAt, deliverable)
      ) {
        throw new IntegrationConnectionStateError(
          "Requested schedule is outside the campaign window or before the deliverable is due",
        );
      }
    }

    // revision.copy alone was checked against the constraint pack's
    // maxPostLength at package-approval time (see validateSocialExportPackage
    // in social-exports.ts), but the status actually sent to Mastodon also
    // appends the destination URL (see mastodonRenderedStatusLength), which
    // counts as a fixed weight toward the limit regardless of its real
    // length. Without this, a copy near the limit with a destination attached
    // could be proposed and approved and only fail permanently once
    // execute() re-checks the exact rendered text.
    const constraintPack = socialConstraintPack(
      revision.constraintPack.key,
      revision.constraintPack.revision,
    );
    if (
      constraintPack &&
      mastodonRenderedStatusLength(revision) > constraintPack.maxPostLength
    ) {
      throw new IntegrationConnectionStateError(
        `Rendered status exceeds ${String(constraintPack.maxPostLength)} characters`,
      );
    }

    // ponytail: propose-side check is a fail-fast approximation keyed off
    // ExternalAction.createdAt/scheduledAt (the domain model has no
    // completedAt). The adapter's execute() re-checks against evidence
    // recorded for actually-published statuses and is what actually
    // enforces the policy.
    //
    // Checked and inserted under the same account-scoped advisory lock the
    // execute-time adapter takes (see withPublicationLock in
    // social-publisher-actions.ts): without it, two concurrent proposals for
    // the same account could both read the same reservations, both pass,
    // and both insert, recreating the exact collision this reservation is
    // meant to prevent. Sharing the lock key with execute-time also closes
    // the propose-vs-execute race, and — being a real Postgres advisory
    // lock, not an in-process mutex — this holds across every server/worker
    // process, not just this one.
    // Tracks whether this call's lock body actually inserted a new action
    // versus returning a concurrent winner's (see raceExisting below) — the
    // audit event below must fire only for the former, or a losing racer
    // would emit a second "publication_proposed" event for an action it
    // never created.
    // Plain object (not a bare local), matching the withPublicationLock
    // pattern in social-publisher-actions.ts: a bare `let` mutated only
    // inside the nested lock callback narrows back to its literal initial
    // value at the read below, since TS's control-flow analysis doesn't
    // follow effects across a function boundary.
    const proposalState = { isNew: false };
    const stored =
      await this.socialPublisherReservationStore().withAccountReservationLock(
        connection.companyId,
        connection.accountIdentity,
        async () => {
          // Two concurrent submissions of the same logical request can both
          // miss the pre-lock lookup above (neither has committed yet).
          // Repeat it here, now serialized by the account lock, so the
          // loser returns the winner's already-created action instead of a
          // spurious rate-limit rejection caused by seeing it as a
          // frequency-policy reservation.
          const raceExisting = await findExternalActionReplay({
            externalActions: this.externalActions,
            applicationId,
            capability: mastodonPublicationCapability,
            idempotencyKey,
            isSameRequest,
          });
          if (raceExisting) {
            return raceExisting;
          }
          proposalState.isNew = true;

          const candidateAt = input.scheduledAt ?? new Date().toISOString();
          const recentTimestamps = await this.recentSocialPublishTimestamps(
            connection.companyId,
            connection.accountIdentity,
          );
          const frequency = evaluateSocialPublishFrequency(
            recentTimestamps,
            DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY,
            candidateAt,
          );
          if (!frequency.allowed) {
            throw new IntegrationConnectionStateError(
              `Social publication rejected by frequency policy: ${frequency.reason}`,
            );
          }

          const now = new Date().toISOString();
          const action = parseCompanyDefinition<ExternalAction>(
            "ExternalAction",
            {
              id: randomUUID(),
              type: "external_action",
              schemaVersion: "1.0.0",
              companyId: connection.companyId,
              applicationId,
              createdAt: now,
              createdBy: { kind: "human", id: actorId },
              traceId: randomUUID(),
              causationId: null,
              correlationId: null,
              provenance: [
                {
                  kind: "human",
                  source: "payload-dashboard",
                  observedAt: now,
                  contentSha256: requestSha256,
                },
              ],
              runId: null,
              capability: mastodonPublicationCapability,
              riskClass: 2,
              status: "pending_approval",
              request,
              requestSha256,
              idempotencyKey,
              approvalId: randomUUID(),
              providerReference: null,
            },
          );
          return proposeAndAuditExternalAction({
            externalActions: this.externalActions,
            audit: this.audit,
            action,
            notBefore: input.scheduledAt ?? null,
            writeAudit: false,
            auditEventType: "social_publisher.publication_proposed",
            auditMessage: "Official Mastodon publication proposed",
            companyId: connection.companyId,
            applicationId,
            actorId,
            auditMetadata: () => ({}),
          });
        },
      );
    if (proposalState.isNew) {
      await this.audit({
        eventType: "social_publisher.publication_proposed",
        message: "Official Mastodon publication proposed",
        companyId: connection.companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          actionId: stored.id,
          approvalId: stored.approvalId,
          connectionId: connection.id,
          packageId: input.packageId,
          revision: input.revision,
          revisionSha256: revision.sha256,
          requestSha256: stored.requestSha256,
        },
      });
    }
    return stored;
  }

  private async recentSocialPublishTimestamps(
    companyId: string,
    accountIdentity: string,
  ): Promise<readonly string[]> {
    const reservations =
      await this.socialPublisherReservationStore().recentReservations(
        companyId,
        accountIdentity,
      );
    const now = new Date().toISOString();
    const timestamps: string[] = [];
    for (const reservation of reservations) {
      const parsedRequest = SocialPublicationActionRequestSchema.safeParse(
        reservation.request,
      );
      if (!parsedRequest.success) continue;
      if (parsedRequest.data.scheduledAt !== null) {
        // A frozen schedule reserves its actual publish instant, not the
        // moment it was proposed: using createdAt for a scheduled action
        // would make it look many hours closer to or further from another
        // conflicting scheduled post than it really is, letting both pass
        // this check.
        timestamps.push(parsedRequest.data.scheduledAt);
      } else if (SOCIAL_PUBLISH_UNRESOLVED_STATUSES.has(reservation.status)) {
        // An unscheduled action can still be approved and published at any
        // moment while unresolved: anchoring its reservation to createdAt
        // would let it age out of minGapMs/the rolling window purely by the
        // clock ticking, letting a new proposal claim the same slot while
        // the unresolved one could still land. Pin it to "now" so it keeps
        // blocking until it actually resolves (succeeds/fails/is rejected
        // or cancelled).
        timestamps.push(now);
      } else if (
        reservation.status === "succeeded" &&
        reservation.completedAt
      ) {
        // A succeeded publish reserves its actual completion instant, not the
        // moment it was proposed: an unscheduled proposal can sit in
        // pending_approval/approved for an arbitrary time before executing
        // (approval queues, scheduler delays), so createdAt could be far
        // enough in the past to look clear of minGapMs/windowMs while the
        // real publish only just landed, letting a new proposal silently
        // violate the frequency policy it's meant to enforce.
        timestamps.push(reservation.completedAt);
      } else {
        timestamps.push(reservation.createdAt);
      }
    }
    return timestamps;
  }

  async proposeGooglePlayPublication(
    rawApplicationId: string,
    rawInput: GooglePlayPublicationProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.storeListings)
      throw new Error("Store listing publication is unavailable");
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = GooglePlayPublicationProposalInputSchema.parse(rawInput);
    const [application, connection, proposal, companyId] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.storeListings.requireCurrentProposal(
        applicationId,
        input.proposalId,
      ),
      this.applications.companyId(applicationId),
    ]);
    if (!connection)
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    const packageName =
      application.configuration.packageIdentifiers.androidPackageName;
    const connectedPackage = safeGooglePlayPackage(connection.accountIdentity);
    if (
      application.status !== "active" ||
      !application.controls.externalActionsEnabled ||
      !application.controls.publishingEnabled ||
      !packageName ||
      application.configuration.stores.googlePlayPackage !== packageName ||
      proposal.platform !== "google_play" ||
      proposal.applicationId !== applicationId ||
      proposal.externalAppId !== packageName ||
      canonicalSha256(proposal.targetContent) !==
        proposal.targetContentSha256 ||
      connection.provider !== googlePlayMcpProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.manifestRevision !== googlePlayMcpAdapterRevision ||
      connectedPackage !== packageName ||
      !connection.capabilities.includes(
        googlePlayListingPublicationCapability,
      ) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope) ||
      !connection.grantedScopes.includes(googlePlayListingWriteScope) ||
      !connection.grantedScopes.includes(googlePlayEditCommitScope)
    )
      throw new IntegrationConnectionStateError(
        "Connection cannot publish application-scoped Google Play metadata",
      );
    const request = GooglePlayPublicationActionRequestSchema.parse({
      connectionId: connection.id,
      packageName,
      proposal,
      previewDiff: proposal.diff,
    });
    const requestSha256 = canonicalSha256(request);
    const now = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: proposal.id,
      correlationId: proposal.id,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt: now,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: googlePlayListingPublicationCapability,
      riskClass: 2,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey: `google-play-publication:${connection.id}:${input.requestId}`,
      approvalId: randomUUID(),
      providerReference: null,
    });
    return proposeAndAuditExternalAction({
      externalActions: this.externalActions,
      audit: this.audit,
      action,
      auditEventType: "google_play.publication_proposed",
      auditMessage: "Google Play metadata publication proposed",
      companyId: connection.companyId,
      applicationId,
      actorId,
      auditMetadata: (stored) => ({
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        proposalId: proposal.id,
        proposalContentSha256: proposal.targetContentSha256,
        requestSha256: stored.requestSha256,
      }),
    });
  }

  async proposeGooglePlayReleaseSubmission(
    rawApplicationId: string,
    rawInput: GooglePlayReleaseSubmissionProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.releaseArtifacts) {
      throw new Error("Release artifact submission is unavailable");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input =
      GooglePlayReleaseSubmissionProposalInputSchema.parse(rawInput);
    const [
      application,
      connection,
      artifact,
      campaignSnapshot,
      companyId,
      existingActions,
    ] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.releaseArtifacts.get(applicationId, input.artifactId),
      this.campaignStore().snapshot(applicationId),
      this.applications.companyId(applicationId),
      this.externalActions.list(applicationId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    if (!artifact) {
      throw new ReleaseArtifactNotFoundError("Release artifact was not found");
    }
    const campaign = campaignSnapshot.campaigns.find(
      (candidate) => candidate.id === input.campaignId,
    );
    if (!campaign) {
      throw new ReleaseArtifactNotFoundError("Release campaign was not found");
    }
    const packageName =
      application.configuration.packageIdentifiers.androidPackageName;
    const connectedPackage = safeGooglePlayPackage(connection.accountIdentity);
    const artifactHost = new URL(artifact.downloadUrl).hostname.toLowerCase();
    const readiness = evaluateReleaseCampaignReadiness({
      application: {
        id: application.id,
        status: application.status,
        controls: application.controls,
        stores: application.configuration.stores,
        packageIdentifiers: application.configuration.packageIdentifiers,
      },
      campaign,
      artifact,
    });
    if (
      !readiness.submission.ready ||
      artifact.platform !== "google_play" ||
      artifact.kind !== "aab" ||
      !packageName ||
      application.configuration.stores.googlePlayPackage !== packageName ||
      !application.configuration.releaseArtifacts.allowedDownloadHosts.includes(
        artifactHost,
      ) ||
      connection.provider !== googlePlayMcpProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.manifestRevision !== googlePlayMcpAdapterRevision ||
      connectedPackage !== packageName ||
      !connection.capabilities.includes(
        googlePlayReleaseSubmissionCapability,
      ) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope) ||
      !connection.grantedScopes.includes(googlePlayBundleUploadScope) ||
      !connection.grantedScopes.includes(googlePlayTrackWriteScope) ||
      !connection.grantedScopes.includes(googlePlayEditCommitScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot submit this application-scoped Google Play release",
      );
    }
    const request = GooglePlayReleaseSubmissionActionRequestSchema.parse({
      connectionId: connection.id,
      packageName,
      campaign,
      campaignSha256: canonicalSha256(campaign),
      artifact,
      artifactSha256: canonicalSha256(artifact),
      readiness,
      readinessSha256: canonicalSha256(readiness),
      track: input.track,
      releaseName:
        input.releaseName ?? `${artifact.version} (${artifact.build})`,
      releaseStatus: "draft",
    });
    const requestSha256 = canonicalSha256(request);
    const idempotencyKey = `google-play-release-submission:${connection.id}:${input.requestId}`;
    const duplicate = existingActions.find((candidate) => {
      if (
        candidate.capability !== googlePlayReleaseSubmissionCapability ||
        ![
          "pending_approval",
          "approved",
          "executing",
          "succeeded",
          "reconciling",
        ].includes(candidate.status)
      ) {
        return false;
      }
      const candidateRequest =
        GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
          candidate.request,
        );
      return (
        candidateRequest.success &&
        candidateRequest.data.artifact.id === artifact.id
      );
    });
    if (duplicate) {
      if (
        duplicate.idempotencyKey === idempotencyKey &&
        duplicate.requestSha256 === requestSha256
      ) {
        return duplicate;
      }
      throw new IntegrationConnectionStateError(
        "This release artifact already has an active or completed submission",
      );
    }
    const observedAt = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: artifact.id,
      correlationId: campaign.id,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: googlePlayReleaseSubmissionCapability,
      riskClass: 3,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });
    const stored = await this.externalActions.propose(action);
    await this.audit({
      eventType: "google_play.release_submission_proposed",
      message: "Google Play draft release submission proposed",
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        campaignId: campaign.id,
        artifactId: artifact.id,
        artifactRevision: artifact.revision,
        artifactSha256: artifact.sha256,
        track: request.track,
        requestSha256: stored.requestSha256,
      },
    });
    return stored;
  }

  async proposeGooglePlayOpenTesting(
    rawApplicationId: string,
    rawInput: GooglePlayOpenTestingProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    if (!this.releaseArtifacts) {
      throw new Error("Release artifact promotion is unavailable");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = GooglePlayOpenTestingProposalInputSchema.parse(rawInput);
    const [
      application,
      connection,
      artifact,
      campaignSnapshot,
      companyId,
      existingActions,
    ] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationStore().get(applicationId, input.connectionId),
      this.releaseArtifacts.get(applicationId, input.artifactId),
      this.campaignStore().snapshot(applicationId),
      this.applications.companyId(applicationId),
      this.externalActions.list(applicationId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    if (!artifact) {
      throw new ReleaseArtifactNotFoundError("Release artifact was not found");
    }
    const campaign = campaignSnapshot.campaigns.find(
      (candidate) => candidate.id === input.campaignId,
    );
    if (!campaign) {
      throw new ReleaseArtifactNotFoundError("Release campaign was not found");
    }
    const sourceSubmission = existingActions.find((candidate) => {
      if (
        candidate.capability !== googlePlayReleaseSubmissionCapability ||
        candidate.status !== "succeeded" ||
        !candidate.providerReference
      ) {
        return false;
      }
      const sourceRequest =
        GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
          candidate.request,
        );
      return (
        sourceRequest.success &&
        sourceRequest.data.artifact.id === artifact.id &&
        sourceRequest.data.artifactSha256 === canonicalSha256(artifact) &&
        sourceRequest.data.connectionId === connection.id
      );
    });
    if (!sourceSubmission?.providerReference) {
      throw new IntegrationConnectionStateError(
        "A reconciled Google Play draft submission is required before promotion",
      );
    }
    const sourceRequest = GooglePlayReleaseSubmissionActionRequestSchema.parse(
      sourceSubmission.request,
    );
    const providerPrefix = `${sourceRequest.packageName}:${sourceRequest.track}:`;
    const rawVersionCode = sourceSubmission.providerReference.startsWith(
      providerPrefix,
    )
      ? sourceSubmission.providerReference.slice(providerPrefix.length)
      : "";
    const versionCode = Number(rawVersionCode);
    if (
      !Number.isSafeInteger(versionCode) ||
      versionCode <= 0 ||
      String(versionCode) !== rawVersionCode ||
      Number(artifact.build) !== versionCode
    ) {
      throw new IntegrationConnectionStateError(
        "Source submission version code does not match the approved artifact",
      );
    }

    const packageName =
      application.configuration.packageIdentifiers.androidPackageName;
    const track =
      application.configuration.stores.googlePlayOpenTestingTrack ?? null;
    const connectedPackage = safeGooglePlayPackage(connection.accountIdentity);
    const readiness = evaluateReleaseCampaignReadiness({
      application: {
        id: application.id,
        status: application.status,
        controls: application.controls,
        stores: application.configuration.stores,
        packageIdentifiers: application.configuration.packageIdentifiers,
      },
      campaign,
      artifact,
    });
    if (
      !readiness.submission.ready ||
      artifact.platform !== "google_play" ||
      artifact.kind !== "aab" ||
      !packageName ||
      !track ||
      application.configuration.stores.googlePlayPackage !== packageName ||
      connection.provider !== googlePlayMcpProvider ||
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !companyId ||
      connection.companyId !== companyId ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      connection.manifestRevision !== googlePlayMcpAdapterRevision ||
      connectedPackage !== packageName ||
      !connection.capabilities.includes(
        googlePlayOpenTestingPromotionCapability,
      ) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope) ||
      !connection.grantedScopes.includes(googlePlayTrackWriteScope) ||
      !connection.grantedScopes.includes(googlePlayEditCommitScope)
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot promote this application-scoped Google Play release",
      );
    }

    const request = GooglePlayOpenTestingActionRequestSchema.parse({
      connectionId: connection.id,
      packageName,
      campaign,
      campaignSha256: canonicalSha256(campaign),
      artifact,
      artifactSha256: canonicalSha256(artifact),
      readiness,
      readinessSha256: canonicalSha256(readiness),
      sourceSubmission: {
        actionId: sourceSubmission.id,
        requestSha256: sourceSubmission.requestSha256,
        providerReference: sourceSubmission.providerReference,
        track: sourceRequest.track,
        versionCode,
      },
      track,
      releaseName:
        input.releaseName ?? `${artifact.version} (${artifact.build})`,
      releaseStatus: "completed",
      releaseNotes: input.releaseNotes,
      changesInReviewBehavior: input.allowInReviewReplacement
        ? "CANCEL_IN_REVIEW_AND_SUBMIT"
        : "ERROR_IF_IN_REVIEW",
    });
    const requestSha256 = canonicalSha256(request);
    const idempotencyKey = `google-play-open-testing:${connection.id}:${input.requestId}`;
    const duplicate = existingActions.find((candidate) => {
      if (
        candidate.capability !== googlePlayOpenTestingPromotionCapability ||
        ![
          "pending_approval",
          "approved",
          "executing",
          "succeeded",
          "reconciling",
        ].includes(candidate.status)
      ) {
        return false;
      }
      const candidateRequest =
        GooglePlayOpenTestingActionRequestSchema.safeParse(candidate.request);
      return (
        candidateRequest.success &&
        candidateRequest.data.artifact.id === artifact.id
      );
    });
    if (duplicate) {
      if (
        duplicate.idempotencyKey === idempotencyKey &&
        duplicate.requestSha256 === requestSha256
      ) {
        return duplicate;
      }
      throw new IntegrationConnectionStateError(
        "This release artifact already has an active or completed open-testing promotion",
      );
    }

    const observedAt = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: sourceSubmission.id,
      correlationId: campaign.id,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt,
          contentSha256: requestSha256,
        },
      ],
      runId: null,
      capability: googlePlayOpenTestingPromotionCapability,
      riskClass: 3,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });
    const stored = await this.externalActions.propose(action);
    await this.audit({
      eventType: "google_play.open_testing_proposed",
      message: "Google Play open-testing promotion proposed",
      companyId: connection.companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        campaignId: campaign.id,
        artifactId: artifact.id,
        sourceSubmissionActionId: sourceSubmission.id,
        versionCode,
        track,
        changesInReviewBehavior: request.changesInReviewBehavior,
        requestSha256: stored.requestSha256,
      },
    });
    return stored;
  }

  private async loadLifecycleDeliveryAudience(
    applicationId: string,
    audienceEvidenceId: string,
  ): Promise<LifecycleDeliveryAudienceState | null> {
    const evidenceStore = this.lifecycleEngagementEvidence;
    if (!evidenceStore) {
      throw new Error("Lifecycle engagement evidence store is not configured");
    }
    const evidence = await evidenceStore.get(applicationId, audienceEvidenceId);
    if (!evidence) return null;
    if (evidence.source !== "lifecycle:audience_dry_run") return null;
    const content = LifecycleAudienceDryRunEvidenceContentSchema.safeParse(
      evidence.content,
    );
    if (!content.success) return null;
    return {
      evidenceId: evidence.id,
      evidenceContentSha256: evidence.contentSha256,
      providerSnapshotId: content.data.dryRun.providerSnapshotId,
      observedAt: content.data.dryRun.observedAt,
      ready: content.data.decision.ready,
      selected: content.data.decision.selected,
      journey: content.data.journey,
    };
  }

  private async evaluateLifecycleDelivery(
    application: OperatorApplication,
    input: LifecycleDeliveryProposalInput,
    evaluatedAt: string,
  ): Promise<LifecycleDeliveryPreview> {
    const applicationId = application.id;
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        `Integration connection ${input.connectionId} was not found for application ${applicationId}`,
      );
    }
    const audience =
      input.audienceEvidenceId === null
        ? null
        : await this.loadLifecycleDeliveryAudience(
            applicationId,
            input.audienceEvidenceId,
          );
    const latest = await this.lifecycleDeliveryStore().latestRevision(
      applicationId,
      input.connectionId,
      input.journey.journeyKey,
    );
    const connectionState: LifecycleDeliveryConnectionState = {
      id: connection.id,
      provider: connection.provider,
      enabled: connection.enabled,
      scope: connection.scope,
      capabilities: connection.capabilities,
      grantedScopes: connection.grantedScopes,
      manifestRevision: connection.manifestRevision,
      secretRef: connection.secretRef,
      health: { status: connection.health.status },
    };
    return evaluateLifecycleDeliveryPreview({
      journey: input.journey,
      application: {
        status: application.status,
        externalActionsEnabled: application.controls.externalActionsEnabled,
        publishingEnabled: application.controls.publishingEnabled,
      },
      connection: connectionState,
      audience,
      audienceEvidenceId: input.audienceEvidenceId,
      command: input.command,
      latestApprovedRevision: latest?.revision ?? null,
      evaluatedAt,
    });
  }

  async previewLifecycleDelivery(
    rawApplicationId: string,
    rawInput: LifecycleDeliveryProposalInput,
  ): Promise<LifecycleDeliveryPreview> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const application = await this.requireApplication(applicationId);
    const input = LifecycleDeliveryProposalInputSchema.parse(rawInput);
    return this.evaluateLifecycleDelivery(
      application,
      input,
      new Date().toISOString(),
    );
  }

  async proposeLifecycleDelivery(
    rawApplicationId: string,
    rawInput: LifecycleDeliveryProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const application = await this.requireApplication(applicationId);
    const input = LifecycleDeliveryProposalInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const preview = await this.evaluateLifecycleDelivery(
      application,
      input,
      new Date().toISOString(),
    );
    if (!preview.ready) {
      throw new LifecycleDeliveryNotReadyError(
        `Lifecycle delivery is not ready: ${preview.issues
          .map((issue) => issue.code)
          .join(", ")}`,
        preview.issues,
      );
    }
    const connection = await this.integrationStore().get(
      applicationId,
      input.connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        `Integration connection ${input.connectionId} was not found for application ${applicationId}`,
      );
    }
    const audience =
      input.command.kind === "pause_journey" ||
      input.audienceEvidenceId === null
        ? null
        : await this.loadLifecycleDeliveryAudience(
            applicationId,
            input.audienceEvidenceId,
          );
    if (input.command.kind !== "pause_journey" && !audience) {
      throw new LifecycleDeliveryNotReadyError(
        "Lifecycle delivery requires approved audience dry-run evidence",
        [
          {
            code: "audience.evidence_missing",
            path: "audienceEvidenceId",
            message: "Approved audience dry-run evidence was not found",
          },
        ],
      );
    }

    const request: LifecycleDeliveryActionRequest =
      buildLifecycleDeliveryActionRequest({
        journey: input.journey,
        audience,
        command: input.command,
      });
    const requestSha256 = canonicalSha256(request);
    const idempotencyKey = `lifecycle-delivery:${createHash("sha256")
      .update(`${connection.id}:${input.idempotencyKey}`)
      .digest("hex")
      .slice(0, 40)}`;
    const claimInput = {
      applicationId,
      connectionId: connection.id,
      journeyKey: input.journey.journeyKey,
      revision: input.journey.revision,
      commandKind: input.command.kind,
      operationKey: lifecycleDeliveryOperationKey(input.command),
      idempotencyKey,
      requestSha256,
    };

    const observedAt = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: observedAt,
      createdBy: { kind: "human", id: actorId },
      traceId: input.traceId ?? randomUUID(),
      causationId: input.causationId ?? null,
      correlationId: input.correlationId ?? null,
      provenance: [
        {
          kind: "human",
          source: "operator-api",
          observedAt,
          contentSha256: requestSha256,
          revision: String(input.journey.revision),
        },
      ],
      runId: null,
      capability:
        input.command.kind === "pause_journey"
          ? lifecycleDeliveryPauseCapability
          : lifecycleDeliveryCapability,
      riskClass: 3,
      status: "pending_approval",
      request,
      requestSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });

    let claim = await this.lifecycleDeliveryStore().claimCommand(claimInput);
    if (!claim.claimed && claim.claim?.actionId) {
      const existingActions = await this.externalActions.list(applicationId);
      const prior = existingActions.find(
        (candidate) => candidate.id === claim.claim?.actionId,
      );
      // A terminal prior action (for example an ambiguous write left in
      // reconciliation) must not block a corrected submission forever.
      if (prior && ["failed", "rejected", "cancelled"].includes(prior.status)) {
        await this.lifecycleDeliveryStore().releaseCommand({
          ...claimInput,
          operationKey: claim.claim.operationKey,
          idempotencyKey: claim.claim.idempotencyKey,
          requestSha256: claim.claim.requestSha256,
        });
        claim = await this.lifecycleDeliveryStore().claimCommand(claimInput);
      }
    }
    const claimIdempotencyKey = claim.claim?.idempotencyKey ?? null;
    const claimRequestSha256 = claim.claim?.requestSha256 ?? null;
    const claimActionId = claim.claim?.actionId ?? null;
    if (!claim.claimed) {
      if (
        claimIdempotencyKey !== idempotencyKey ||
        claimRequestSha256 !== requestSha256
      ) {
        throw new IntegrationConnectionStateError(
          "This lifecycle delivery command already has an active or completed action",
        );
      }
      if (claimActionId) {
        const actions = await this.externalActions.list(applicationId);
        const found = actions.find(
          (candidate) => candidate.id === claimActionId,
        );
        if (found) return found;
      }
    }

    const stored = await this.externalActions.propose(action);
    await this.lifecycleDeliveryStore().attachCommandAction({
      ...claimInput,
      actionId: stored.id,
    });
    await this.audit({
      eventType: "lifecycle.delivery_proposed",
      message: "Lifecycle delivery command proposed",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        commandKind: input.command.kind,
        journeyKey: input.journey.journeyKey,
        revision: input.journey.revision,
        selectionPolicySha256: request.selectionPolicySha256,
        audienceEvidenceId: audience?.evidenceId ?? null,
        requestSha256: stored.requestSha256,
      },
    });
    return stored;
  }
}
