import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Run } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  AppleStoreListingCollectionInputSchema,
  ChatwootAccountIdentitySchema,
  AppMarketCollectionInputSchema,
  AppTweakKeywordMetricsCollectionInputSchema,
  AsoConnectInspectionInputSchema,
  CustomerVoiceCollectionInputSchema,
  Ga4CollectionInputSchema,
  SearchConsoleCollectionInputSchema,
  MarketClaimInputSchema,
  RepositoryBindingIdSchema,
  RepositoryCiCollectionQueueRequestSchema,
  RepositoryCiEvidenceCollectionInputSchema,
  SearchConsoleSiteUrlSchema,
  StoreReportCollectionInputSchema,
  SupportProductSignalExtractLabelsInputSchema,
  supportProductSignalExtractLabelsCapability,
  GooglePlayListingCollectionInputSchema,
  appleAnalyticsReadScope,
  appleAppMetadataReadScope,
  appleAppStoreConnectProvider,
  appleStoreListingCollectionCapability,
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketProvider,
  appMarketReadScope,
  appTweakKeywordMetricsCapability,
  appTweakKeywordMetricsReadScope,
  appTweakProvider,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectCapability,
  asoConnectMetadataReadScope,
  asoConnectProvider,
  asoConnectValidationScope,
  chatwootConversationsReadScope,
  chatwootProvider,
  chatwootWebhookReadScope,
  chatwootWebhookSigningCapability,
  customerVoiceCollectionCapability,
  customerVoiceFeedProvider,
  customerVoiceFeedReadScope,
  ga4Provider,
  ga4CollectionCapability,
  ga4ReadOnlyScope,
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
  googlePlayListingCollectionCapability,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
  googlePlayReportingScope,
  githubProvider,
  marketClaimCapability,
  parseAppleAppAccountIdentity,
  parseGooglePlayAccountIdentity,
  repositoryCiEvidenceCollectionCapability,
  searchConsoleProvider,
  searchConsoleCollectionCapability,
  searchConsoleReadOnlyScope,
  storeReportCollectionCapability,
  type AppleStoreListingCollectionInput,
  type AppMarketCollectionInput,
  type AppTweakKeywordMetricsCollectionInput,
  type AsoConnectInspectionInput,
  type CustomerVoiceCollectionInput,
  type Ga4CollectionInput,
  type GooglePlayListingCollectionInput,
  type MarketClaimInput,
  type OperatorApplication,
  type RepositoryCiCollectionQueueRequest,
  type SearchConsoleCollectionInput,
  type StoreReportCollectionInput,
  type SupportProductSignalExtractLabelsInput,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  type ApplicationStore,
  type IntegrationConnectionStore,
  RepositoryBindingConflictError,
  RepositoryBindingNotFoundError,
  type RepositoryCiEvidenceStore,
  type SupportEventStore,
  IntegrationConnectionStateError,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import {
  queueCapabilityRunFromConnection,
  queueCapabilityRunWithoutConnection,
} from "./capability-run-queue.js";
import { repositoryBindingConnectionRejection } from "./repository-binding-command-service.js";
import type { RunControl } from "./routes/runs.js";

function missingApplication(applicationId: string): ApplicationNotFoundError {
  return new ApplicationNotFoundError(`Application ${applicationId} not found`);
}

// Application and capability namespaces are enforced by the existing run ledger.
// Actor binding prevents another operator's UUID from replaying this request.
// Preserve the existing measurement: prefix for outstanding GA4/GSC requests.
function collectionQueueKey(actorId: string, requestId: string): string {
  const id = z.uuid().parse(requestId).toLowerCase();
  const actor = z.string().min(1).max(200).parse(actorId);
  return `measurement:${createHash("sha256").update(actor).digest("hex")}:${id}`;
}

export class CollectionQueueService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly connections: IntegrationConnectionStore,
    private readonly runControl: RunControl,
    private readonly audit: AuditRecorder,
    private readonly repositoryBindings?: Pick<
      RepositoryCiEvidenceStore,
      "getBinding"
    >,
    private readonly supportEndpoints?: Pick<
      SupportEventStore,
      "resolveEndpoint"
    >,
  ) {}

  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    return application;
  }

  async queueGa4Collection(
    applicationId: string,
    input: Ga4CollectionInput,
    actorId: string,
    requestId: string,
  ): Promise<Run> {
    applicationId = ApplicationIdSchema.parse(applicationId).toLowerCase();
    input = Ga4CollectionInputSchema.parse(input);
    const idempotencyKey = collectionQueueKey(actorId, requestId);
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) =>
        connection.provider !== ga4Provider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        !connection.enabled ||
        !connection.capabilities.includes(ga4CollectionCapability) ||
        !connection.grantedScopes.includes(ga4ReadOnlyScope) ||
        !/^properties\/[1-9][0-9]*$/.test(connection.accountIdentity)
          ? "Connection cannot collect application-scoped GA4 data"
          : null,
      role: "analytics-collector",
      capability: ga4CollectionCapability,
      input,
      idempotencyKey,
      auditEventType: "measurement.ga4.queued",
      auditMessage: `GA4 ${input.stream} collection queued`,
      auditMetadata: (connection) => ({
        requestId: requestId.toLowerCase(),
        connectionId: connection.id,
        property: connection.accountIdentity,
        stream: input.stream,
        metricCount: input.metrics.length,
        dimensionCount: input.dimensions.length,
      }),
    });
    return run;
  }

  async queueSearchConsoleCollection(
    applicationId: string,
    input: SearchConsoleCollectionInput,
    actorId: string,
    requestId: string,
  ): Promise<Run> {
    applicationId = ApplicationIdSchema.parse(applicationId).toLowerCase();
    input = SearchConsoleCollectionInputSchema.parse(input);
    const idempotencyKey = collectionQueueKey(actorId, requestId);
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) =>
        connection.provider !== searchConsoleProvider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        !connection.enabled ||
        !connection.capabilities.includes(searchConsoleCollectionCapability) ||
        !connection.grantedScopes.includes(searchConsoleReadOnlyScope) ||
        !SearchConsoleSiteUrlSchema.safeParse(connection.accountIdentity)
          .success ||
        connection.accountIdentity !== input.expectedSiteUrl
          ? "Connection cannot collect application-scoped Search Console data"
          : null,
      role: "analytics-collector",
      capability: searchConsoleCollectionCapability,
      input,
      idempotencyKey,
      auditEventType: "measurement.search_console.queued",
      auditMessage: `Search Console ${input.stream} collection queued`,
      auditMetadata: (connection) => ({
        requestId: requestId.toLowerCase(),
        connectionId: connection.id,
        property: connection.accountIdentity,
        stream: input.stream,
        searchType: input.searchType,
        metricCount: input.metrics.length,
        dimensionCount: input.dimensions.length,
      }),
    });
    return run;
  }

  async queueStoreReportCollection(
    applicationId: string,
    rawInput: StoreReportCollectionInput,
    actorId: string,
  ): Promise<Run> {
    const input = StoreReportCollectionInputSchema.parse(rawInput);
    const expectedScopes =
      input.provider === appleAppStoreConnectProvider
        ? [appleAnalyticsReadScope]
        : input.provider === googlePlayCloudStorageProvider
          ? [googlePlayCloudStorageReadScope]
          : [googlePlayReportingScope, googlePlayPublisherScope];
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) =>
        connection.provider !== input.provider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        !connection.enabled ||
        !connection.capabilities.includes(storeReportCollectionCapability) ||
        connection.accountIdentity !== input.expectedAccountIdentity ||
        !expectedScopes.every((scope) =>
          connection.grantedScopes.includes(scope),
        )
          ? "Connection cannot collect application-scoped store reports"
          : null,
      role: "analytics-collector",
      capability: storeReportCollectionCapability,
      input,
      idempotencyKey: `store-report:${input.connectionId}:${input.reportKind}:${randomUUID()}`,
      auditEventType: "measurement.store_report.queued",
      auditMessage: `${input.provider} ${input.reportKind} collection queued`,
      auditMetadata: (connection) => ({
        connectionId: connection.id,
        provider: input.provider,
        accountIdentity: connection.accountIdentity,
        reportKind: input.reportKind,
      }),
    });
    return run;
  }

  async queueGooglePlayListingCollection(
    applicationId: string,
    rawInput: GooglePlayListingCollectionInput,
    actorId: string,
    requestId: string,
  ): Promise<Run> {
    applicationId = ApplicationIdSchema.parse(applicationId).toLowerCase();
    const input = GooglePlayListingCollectionInputSchema.parse(rawInput);
    const idempotencyKey = collectionQueueKey(actorId, requestId);
    const application = await this.requireApplication(applicationId);
    const { packageName } = parseGooglePlayAccountIdentity(
      input.expectedAccountIdentity,
    );
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) =>
        connection.provider !== googlePlayMcpProvider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        !connection.enabled ||
        !connection.capabilities.includes(
          googlePlayListingCollectionCapability,
        ) ||
        !connection.grantedScopes.includes(googlePlayPublisherScope) ||
        connection.accountIdentity !== input.expectedAccountIdentity ||
        application.configuration.stores.googlePlayPackage !== packageName ||
        !connection.secretRef
          ? "Connection cannot collect the application-scoped Google Play listing"
          : null,
      role: "aso-release-manager",
      capability: googlePlayListingCollectionCapability,
      input,
      idempotencyKey,
      auditEventType: "store_listing.google_play.queued",
      auditMessage: "Google Play listing collection queued",
      auditMetadata: (connection) => ({
        requestId: requestId.toLowerCase(),
        connectionId: connection.id,
        accountIdentity: connection.accountIdentity,
        manifestRevision: connection.manifestRevision,
      }),
    });
    return run;
  }

  async queueAppleStoreListingCollection(
    applicationId: string,
    rawInput: AppleStoreListingCollectionInput,
    actorId: string,
    requestId: string,
  ): Promise<Run> {
    applicationId = ApplicationIdSchema.parse(applicationId).toLowerCase();
    const input = AppleStoreListingCollectionInputSchema.parse(rawInput);
    const idempotencyKey = collectionQueueKey(actorId, requestId);
    const application = await this.requireApplication(applicationId);
    const { appId } = parseAppleAppAccountIdentity(
      input.expectedAccountIdentity,
    );
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) =>
        connection.provider !== appleAppStoreConnectProvider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        !connection.enabled ||
        !connection.capabilities.includes(
          appleStoreListingCollectionCapability,
        ) ||
        !connection.grantedScopes.includes(appleAppMetadataReadScope) ||
        connection.accountIdentity !== input.expectedAccountIdentity ||
        application.configuration.stores.appleAppId !== appId ||
        !connection.secretRef
          ? "Connection cannot collect application-scoped App Store listing"
          : null,
      role: "aso-release-manager",
      capability: appleStoreListingCollectionCapability,
      input,
      idempotencyKey,
      auditEventType: "store_listing.apple.queued",
      auditMessage: "App Store Connect listing collection queued",
      auditMetadata: (connection) => ({
        requestId: requestId.toLowerCase(),
        connectionId: connection.id,
        accountIdentity: connection.accountIdentity,
        platform: input.platform,
        ...(input.includeScreenshots ? { includeScreenshots: true } : {}),
      }),
    });
    return run;
  }

  async queueCustomerVoiceCollection(
    applicationId: string,
    rawInput: CustomerVoiceCollectionInput,
    actorId: string,
  ): Promise<Run> {
    const input = CustomerVoiceCollectionInputSchema.parse(rawInput);
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) => {
        if (
          connection.provider !== input.provider ||
          connection.scope !== "application" ||
          connection.applicationId !== applicationId ||
          !connection.enabled ||
          !connection.capabilities.includes(
            customerVoiceCollectionCapability,
          ) ||
          connection.accountIdentity !== input.expectedAccountIdentity
        ) {
          return "Connection cannot collect application-scoped customer voice";
        }
        if (input.provider === customerVoiceFeedProvider) {
          if (
            !connection.grantedScopes.includes(customerVoiceFeedReadScope) ||
            !connection.secretRef
          ) {
            return "Connection cannot collect application-scoped customer voice";
          }
        } else if (input.provider === chatwootProvider) {
          if (
            !connection.grantedScopes.includes(
              chatwootConversationsReadScope,
            ) ||
            !connection.secretRef
          ) {
            return "Connection cannot collect application-scoped customer voice";
          }
        } else if (
          !connection.grantedScopes.includes(googlePlayPublisherScope)
        ) {
          return "Connection cannot collect application-scoped customer voice";
        }
        return null;
      },
      role: "customer-researcher",
      capability: customerVoiceCollectionCapability,
      input,
      idempotencyKey: `customer-voice:${input.connectionId}:${randomUUID()}`,
      auditEventType: "evidence.customer_voice.queued",
      auditMessage: `${input.provider} customer voice collection queued`,
      auditMetadata: (connection) => ({
        connectionId: connection.id,
        provider: input.provider,
      }),
    });
    return run;
  }

  async queueSupportProductSignalExtraction(
    rawApplicationId: string,
    rawInput: SupportProductSignalExtractLabelsInput,
    actorId: string,
    requestId: string,
  ): Promise<Run> {
    const applicationId =
      ApplicationIdSchema.parse(rawApplicationId).toLowerCase();
    const input = SupportProductSignalExtractLabelsInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(
      ApplicationIdSchema.parse(applicationId),
    );
    if (!companyId) throw missingApplication(applicationId);
    const idempotencyKey = collectionQueueKey(actorId, requestId);
    if (!this.supportEndpoints) {
      throw new IntegrationConnectionStateError(
        "Support endpoint authorization is unavailable",
      );
    }
    const endpoint = await this.supportEndpoints.resolveEndpoint(
      input.endpointId,
    );
    const accountId = (identity: string) => {
      const parsed = ChatwootAccountIdentitySchema.safeParse(identity);
      return parsed.success
        ? new URL(parsed.data).pathname.split("/").at(-1)
        : null;
    };
    if (
      endpoint?.applicationId !== applicationId ||
      endpoint.companyId !== companyId ||
      !endpoint.enabled ||
      endpoint.provider !== chatwootProvider
    ) {
      throw new IntegrationConnectionStateError(
        "Support endpoint is unavailable for this application",
      );
    }
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: endpoint.connectionId,
      actorId,
      assertConnection: (connection) =>
        connection.provider !== chatwootProvider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        connection.companyId !== companyId ||
        !connection.enabled ||
        connection.health.status !== "healthy" ||
        !connection.capabilities.includes(chatwootWebhookSigningCapability) ||
        !connection.grantedScopes.includes(chatwootWebhookReadScope) ||
        accountId(connection.accountIdentity) !== endpoint.externalAccountId ||
        endpoint.id !== input.endpointId
          ? "Connection cannot authorize support label extraction"
          : null,
      role: "support-label-extractor",
      capability: supportProductSignalExtractLabelsCapability,
      input,
      idempotencyKey,
      auditEventType: "support_product_signal.extraction.queued",
      auditMessage: "Support product signal label extraction queued",
      auditMetadata: (connection) => ({
        requestId: requestId.toLowerCase(),
        connectionId: connection.id,
        endpointId: endpoint.id,
        limit: input.limit,
      }),
    });
    return run;
  }

  async queueMarketClaim(
    rawApplicationId: string,
    rawInput: MarketClaimInput,
    actorId: string,
  ): Promise<Run> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = MarketClaimInputSchema.parse(rawInput);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);
    const requestHash = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    return queueCapabilityRunWithoutConnection({
      runControl: this.runControl,
      audit: this.audit,
      companyId,
      applicationId,
      actorId,
      role: "customer-researcher",
      capability: marketClaimCapability,
      input,
      idempotencyKey: `market-claim:${applicationId}:${requestHash}`,
      auditEventType: "evidence.market_claim.queued",
      auditMessage: "Competitor source claim queued for recording",
      auditMetadata: {
        competitorName: input.competitorName,
        sourceUrl: input.sourceUrl,
        requestHash,
      },
    });
  }

  async queueAppTweakKeywordMetricsCollection(
    rawApplicationId: string,
    rawInput: AppTweakKeywordMetricsCollectionInput,
    actorId: string,
  ): Promise<Run> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = AppTweakKeywordMetricsCollectionInputSchema.parse(rawInput);
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) =>
        connection.provider !== appTweakProvider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        !connection.enabled ||
        connection.health.status !== "healthy" ||
        !connection.secretRef ||
        connection.accountIdentity !== input.accountIdentity ||
        !connection.capabilities.includes(appTweakKeywordMetricsCapability) ||
        !connection.grantedScopes.includes(appTweakKeywordMetricsReadScope)
          ? "Connection cannot collect application-scoped AppTweak keyword metrics"
          : null,
      role: "aso-release-manager",
      capability: appTweakKeywordMetricsCapability,
      input,
      idempotencyKey: `apptweak-keyword-metrics:${applicationId}:${input.idempotencyKey}`,
      auditEventType: "aso.apptweak.keyword_metrics.queued",
      auditMessage: "AppTweak keyword metrics collection queued",
      auditMetadata: (connection) => ({
        connectionId: connection.id,
        accountIdentity: connection.accountIdentity,
        keywordCount: input.keywords.length,
        device: input.device,
        country: input.country,
        maxCreditCost: input.maxCreditCost,
      }),
    });
    return run;
  }

  async queueAppMarketCollection(
    rawApplicationId: string,
    rawInput: AppMarketCollectionInput,
    actorId: string,
  ): Promise<Run> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = AppMarketCollectionInputSchema.parse(rawInput);
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) =>
        connection.provider !== appMarketProvider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        !connection.enabled ||
        connection.health.status !== "healthy" ||
        connection.secretRef !== null ||
        connection.accountIdentity !== appMarketAccountIdentity ||
        connection.manifestRevision !== appMarketAdapterRevision ||
        !connection.capabilities.includes(appMarketCollectionCapability) ||
        !connection.grantedScopes.includes(appMarketReadScope)
          ? "Connection cannot collect application-scoped public app-market evidence"
          : null,
      role: "growth-analyst",
      capability: appMarketCollectionCapability,
      input,
      idempotencyKey: `app-market:${applicationId}:${input.idempotencyKey}`,
      auditEventType: "aso.app_market.collection.queued",
      auditMessage: "Public app-market evidence collection queued",
      auditMetadata: (connection) => ({
        connectionId: connection.id,
        operation: input.operation.kind,
        country: input.country,
        adapterRevision: appMarketAdapterRevision,
      }),
    });
    return run;
  }

  async queueAsoConnectInspection(
    rawApplicationId: string,
    rawInput: AsoConnectInspectionInput,
    actorId: string,
  ): Promise<Run> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = AsoConnectInspectionInputSchema.parse(rawInput);
    const application = await this.requireApplication(applicationId);
    const bundleId = application.configuration.packageIdentifiers.iosBundleId;
    const requiredScope =
      input.operation.kind === "validate_proposal"
        ? asoConnectValidationScope
        : asoConnectMetadataReadScope;
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: input.connectionId,
      actorId,
      assertConnection: (connection) =>
        !bundleId ||
        connection.provider !== asoConnectProvider ||
        connection.scope !== "application" ||
        connection.applicationId !== applicationId ||
        !connection.enabled ||
        connection.accountIdentity !== asoConnectAccountIdentity(bundleId) ||
        connection.manifestRevision !== asoConnectAdapterRevision ||
        !connection.capabilities.includes(asoConnectCapability) ||
        !connection.grantedScopes.includes(requiredScope) ||
        (input.operation.kind === "current_metadata" && !connection.secretRef)
          ? "Connection cannot perform application-scoped ASO Connect inspection"
          : null,
      role: "aso-release-manager",
      capability: asoConnectCapability,
      input,
      idempotencyKey: `aso-connect:${applicationId}:${input.idempotencyKey}`,
      auditEventType: "aso_connect.inspection_queued",
      auditMessage: "ASO Connect inspection queued",
      auditMetadata: (connection) => ({
        connectionId: connection.id,
        operation: input.operation.kind,
        accountIdentity: connection.accountIdentity,
        manifestRevision: connection.manifestRevision,
      }),
    });
    return run;
  }

  /**
   * Queues the existing read-only GitHub collector for one binding. The
   * repository identity comes from the authoritative binding row, never the
   * caller; the request id is the run idempotency key, so an ambiguous retry
   * replays the same run instead of queuing another.
   */
  async queueRepositoryCiCollection(
    rawApplicationId: string,
    rawBindingId: string,
    raw: RepositoryCiCollectionQueueRequest,
    actorId: string,
  ): Promise<Run> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const bindingId = RepositoryBindingIdSchema.parse(rawBindingId);
    const { requestId, ...bounds } =
      RepositoryCiCollectionQueueRequestSchema.parse(raw);
    if (!this.repositoryBindings)
      throw new Error("Repository binding store is unavailable");
    const binding = await this.repositoryBindings.getBinding(
      applicationId,
      bindingId,
    );
    if (!binding)
      throw new RepositoryBindingNotFoundError(
        "Repository binding was not found for this application",
      );
    if (!binding.enabled)
      throw new RepositoryBindingConflictError(
        "Repository binding is disabled; enable it before collecting",
      );
    const { run } = await queueCapabilityRunFromConnection({
      runControl: this.runControl,
      connections: this.connections,
      audit: this.audit,
      applicationId,
      connectionId: binding.connectionId,
      actorId,
      assertConnection: (connection) =>
        repositoryBindingConnectionRejection(
          connection,
          applicationId,
          binding.repositoryIdentity,
        ),
      role: "researcher",
      capability: repositoryCiEvidenceCollectionCapability,
      input: RepositoryCiEvidenceCollectionInputSchema.parse({
        provider: githubProvider,
        bindingId: binding.id,
        expectedRepositoryIdentity: binding.repositoryIdentity,
        ...bounds,
      }),
      idempotencyKey: `repository-ci:${applicationId}:${requestId}`,
      auditEventType: "repository_ci.collection.queued",
      auditMessage: "Repository CI evidence collection queued",
      auditMetadata: (connection) => ({
        connectionId: connection.id,
        bindingId: binding.id,
        bindingVersion: binding.version,
        repositoryIdentity: binding.repositoryIdentity,
        requestId,
        ...bounds,
      }),
    });
    return run;
  }
}
