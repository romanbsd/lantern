import { createHash } from "node:crypto";
import {
  ChatwootSupportThemeSensor,
  CustomerVoiceFeedSensor,
  CustomerVoiceSensorError,
  GooglePlayReviewSensor,
  createGooglePlayServiceAccountTokenProvider,
  type CustomerVoiceSensor,
} from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type CollectionCursor,
  type Evidence,
  type IntegrationConnection,
  type Provenance,
  type Run,
} from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  ApplicationConfigurationSchema,
  CustomerVoiceCollectionInputSchema,
  CustomerVoiceEvidenceContentSchema,
  CustomerVoicePageSchema,
  chatwootConversationsReadScope,
  chatwootProvider,
  customerVoiceCollectionCapability,
  customerVoiceCollectorId,
  customerVoiceItemStream,
  customerVoiceEvidenceSource,
  customerVoiceFeedProvider,
  customerVoiceFeedReadScope,
  googlePlayConsoleProvider,
  googlePlayPublisherScope,
  parseGooglePlayAccountIdentity,
  type CustomerVoiceProvider,
  type CustomerVoicePage,
} from "@lantern/contracts";
import { redactCustomerText } from "@lantern/core";
import {
  canonicalSha256,
  customerVoiceCheckpointStream,
  PostgresCustomerVoiceStore,
  PostgresIntegrationConnectionStore,
  type CustomerVoiceItemState,
  type DatabaseClient,
  type IntegrationConnectionStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

type CustomerVoiceStore = {
  getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null>;
  recordItem(
    input: CustomerVoiceItemState,
  ): Promise<"created" | "updated" | "unchanged" | "stale" | "suppressed">;
  recordCollectionSuccess(cursor: CollectionCursor): Promise<CollectionCursor>;
  recordCollectionFailure(cursor: CollectionCursor): Promise<CollectionCursor>;
};

type RegisteredCustomerVoiceSensor = Omit<
  CustomerVoiceSensor,
  "sourceAuthority"
> & {
  readonly sourceAuthority: "official_api" | "first_party_export";
};

type CustomerVoiceCollectionInput = ReturnType<
  typeof CustomerVoiceCollectionInputSchema.parse
>;

export class CustomerVoiceSensorRegistry {
  private readonly sensors = new Map<
    CustomerVoiceProvider,
    (
      connection: IntegrationConnection,
      input: CustomerVoiceCollectionInput,
    ) => RegisteredCustomerVoiceSensor
  >();
  register(
    provider: CustomerVoiceProvider,
    factory: (
      connection: IntegrationConnection,
      input: CustomerVoiceCollectionInput,
    ) => RegisteredCustomerVoiceSensor,
  ): void {
    if (this.sensors.has(provider))
      throw new Error(`Customer voice sensor already registered: ${provider}`);
    this.sensors.set(provider, factory);
  }
  resolve(
    provider: CustomerVoiceProvider,
    connection: IntegrationConnection,
    input: CustomerVoiceCollectionInput,
  ) {
    return this.sensors.get(provider)?.(connection, input);
  }
}

export function createCustomerVoiceCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  store: CustomerVoiceStore;
  sensors: CustomerVoiceSensorRegistry;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = CustomerVoiceCollectionInputSchema.parse(run.input);
    const [connection, rawConfiguration] = await Promise.all([
      dependencies.connections.get(run.applicationId, input.connectionId),
      dependencies.loadConfiguration(run.applicationId),
    ]);
    const configuration =
      ApplicationConfigurationSchema.parse(rawConfiguration);
    assertUsableConnection(connection, run.applicationId, configuration, input);
    const sensor = dependencies.sensors.resolve(
      input.provider,
      connection,
      input,
    );
    if (!sensor)
      throw new NonRetryableAgentError(
        `No approved customer voice sensor is registered for ${input.provider}`,
      );
    const expectedAuthority =
      input.provider === customerVoiceFeedProvider
        ? "first_party_export"
        : "official_api";
    if (sensor.sourceAuthority !== expectedAuthority)
      throw new NonRetryableAgentError(
        `Customer voice sensor for ${input.provider} has an unapproved source authority`,
      );
    const termsReference =
      sensor.termsReference ??
      (input.provider === customerVoiceFeedProvider
        ? input.termsReference
        : null);
    assertTermsReference(termsReference);
    if (
      input.provider === customerVoiceFeedProvider &&
      sensor.sourceKind !== input.sourceKind
    )
      throw new NonRetryableAgentError(
        "Customer voice feed kind does not match the request",
      );
    if (
      input.provider === chatwootProvider &&
      sensor.sourceKind !== "support_summary"
    )
      throw new NonRetryableAgentError(
        "Chatwoot sensor kind does not match support themes",
      );
    const itemStream = customerVoiceItemStream(
      sensor.sourceKind,
      connection.id,
    );
    const stream = customerVoiceCheckpointStream(
      itemStream,
      input.expectedAccountIdentity,
    );
    const previous = await dependencies.store.getCursor(
      run.applicationId,
      input.provider,
      stream,
    );
    const attemptedAt = now();
    let cursor = cursorToken(previous);
    const seenCursors = new Set<string>();
    const seenItems = new Map<string, string>();
    let pageCount = 0;
    let itemCount = 0;
    let changedCount = 0;
    let suppressedCount = 0;
    let watermark = previous?.watermarkAt ?? null;
    try {
      for (; pageCount < input.pageLimit; pageCount += 1) {
        if (cursor && seenCursors.has(cursor))
          throw new NonRetryableAgentError(
            "Customer voice pagination cursor repeated",
          );
        if (cursor) seenCursors.add(cursor);
        const page = CustomerVoicePageSchema.parse(
          await sensor.collectPage({
            accountIdentity: connection.accountIdentity,
            cursor,
            pageSize: input.pageSize,
          }),
        );
        assertPage(page, input.provider, connection.accountIdentity);
        for (const item of page.items) {
          itemCount += 1;
          if (itemCount > input.itemLimit)
            throw new NonRetryableAgentError(
              "Customer voice item limit exceeded",
            );
          const externalKeySha256 = sha256(
            `${input.provider}\n${connection.accountIdentity}\n${item.externalId}`,
          );
          const identity = `${externalKeySha256}:${item.updatedAt}`;
          const fingerprint = canonicalSha256(item);
          const duplicate = seenItems.get(identity);
          if (duplicate && duplicate !== fingerprint)
            throw new NonRetryableAgentError(
              "Customer voice pages returned conflicting item versions",
            );
          if (duplicate) continue;
          seenItems.set(identity, fingerprint);
          const stored = await dependencies.store.recordItem(
            itemState(
              run,
              input,
              connection,
              itemStream,
              page,
              item,
              sensor.sourceKind,
              termsReference,
              externalKeySha256,
              attemptedAt,
            ),
          );
          if (stored === "created" || stored === "updated") changedCount += 1;
          if (stored === "suppressed") suppressedCount += 1;
          if (!watermark || item.updatedAt > watermark)
            watermark = item.updatedAt;
        }
        cursor = page.nextCursor;
        if (!cursor) {
          pageCount += 1;
          break;
        }
      }
      const checkpoint = await dependencies.store.recordCollectionSuccess(
        successCursor(
          previous,
          run,
          input.provider,
          stream,
          cursor,
          watermark,
          attemptedAt,
          input.freshnessHours,
        ),
      );
      await progress({
        stage: "customer_voice_recorded",
        provider: input.provider,
        stream,
        pageCount,
        itemCount,
        changedCount,
        suppressedCount,
        cursorVersion: checkpoint.version,
        truncated: cursor !== null,
      });
      return {
        provider: input.provider,
        stream,
        pageCount,
        itemCount,
        changedCount,
        suppressedCount,
        cursorVersion: checkpoint.version,
        truncated: cursor !== null,
      };
    } catch (error) {
      const failure = failureCursor(
        previous,
        run,
        input.provider,
        stream,
        attemptedAt,
        error,
      );
      await dependencies.store.recordCollectionFailure(failure);
      dependencies.logger?.warn(
        {
          eventType: "customer_voice.collection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          provider: input.provider,
          stream,
          errorCode: failure.errorCode,
        },
        "Customer voice collection failed",
      );
      if (error instanceof NonRetryableAgentError) throw error;
      if (error instanceof CustomerVoiceSensorError && !error.retryable)
        throw new NonRetryableAgentError(error.message, { cause: error });
      throw error;
    }
  };
}

export function registerCustomerVoiceCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  googlePlayTimeoutMs: number,
  feedTimeoutMs: number,
  feedAllowedHosts: readonly string[],
  chatwootTimeoutMs: number,
  chatwootAllowedHosts: readonly string[],
  logger: LanternLogger,
): void {
  const registry = new CustomerVoiceSensorRegistry();
  registry.register(googlePlayConsoleProvider, (connection) => {
    if (!connection.secretRef)
      throw new CustomerVoiceSensorError(
        "Google Play connection has no service-account secret reference",
        false,
      );
    let secret: string;
    try {
      secret = resolveSecret(environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new CustomerVoiceSensorError(
          "Google Play service-account secret cannot be resolved",
          false,
          undefined,
          { cause: error },
        );
      throw error;
    }
    return new GooglePlayReviewSensor(
      createGooglePlayServiceAccountTokenProvider(secret),
      googlePlayTimeoutMs,
      fetch,
      logger.child({ component: "google-play-reviews" }),
    );
  });
  registry.register(customerVoiceFeedProvider, (connection, input) => {
    if (input.provider !== customerVoiceFeedProvider)
      throw new CustomerVoiceSensorError(
        "Customer voice feed received the wrong input contract",
        false,
      );
    if (!connection.secretRef)
      throw new CustomerVoiceSensorError(
        "Customer voice feed connection has no bearer-token secret reference",
        false,
      );
    let token: string;
    try {
      token = resolveSecret(environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new CustomerVoiceSensorError(
          "Customer voice feed bearer token cannot be resolved",
          false,
          undefined,
          { cause: error },
        );
      throw error;
    }
    return new CustomerVoiceFeedSensor(
      connection.accountIdentity,
      token,
      input.sourceKind,
      input.termsReference,
      feedAllowedHosts,
      feedTimeoutMs,
      fetch,
      logger.child({ component: "customer-voice-feed" }),
    );
  });
  registry.register(chatwootProvider, (connection, input) => {
    if (input.provider !== chatwootProvider)
      throw new CustomerVoiceSensorError(
        "Chatwoot received the wrong input contract",
        false,
      );
    if (!connection.secretRef)
      throw new CustomerVoiceSensorError(
        "Chatwoot connection has no API-token secret reference",
        false,
      );
    let token: string;
    try {
      token = resolveSecret(environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new CustomerVoiceSensorError(
          "Chatwoot API token cannot be resolved",
          false,
          undefined,
          { cause: error },
        );
      throw error;
    }
    return new ChatwootSupportThemeSensor(
      connection.accountIdentity,
      token,
      input.conversationStatus,
      input.themeLabels,
      input.termsReference,
      chatwootAllowedHosts,
      chatwootTimeoutMs,
      fetch,
      logger.child({ component: "chatwoot-support-themes" }),
    );
  });
  runtime.register(
    customerVoiceCollectionCapability,
    createCustomerVoiceCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      store: new PostgresCustomerVoiceStore(database.sql),
      sensors: registry,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<
          Array<{ configuration: unknown }>
        >`SELECT configuration FROM application_configurations WHERE application_id = ${applicationId}`;
        return rows[0]?.configuration;
      },
    }),
  );
}

function itemState(
  run: Run,
  input: ReturnType<typeof CustomerVoiceCollectionInputSchema.parse>,
  connection: IntegrationConnection,
  stream: string,
  page: CustomerVoicePage,
  item: CustomerVoicePage["items"][number],
  sourceKind: RegisteredCustomerVoiceSensor["sourceKind"],
  termsReference: string,
  externalKeySha256: string,
  seenAt: Date,
): CustomerVoiceItemState {
  const redacted =
    item.deleted || item.text === null
      ? { text: "", redactions: {} }
      : redactCustomerText(item.text, input.sensitiveTerms);
  const content = CustomerVoiceEvidenceContentSchema.parse({
    kind: "customer_voice",
    schemaVersion: "1.0.0",
    sourceKind,
    provider: input.provider,
    externalKeySha256,
    lifecycle: item.deleted ? "deleted" : "active",
    rating: item.deleted ? null : item.rating,
    locale: item.deleted ? null : item.locale,
    text: item.deleted ? null : redacted.text,
    redactions: redacted.redactions,
    untrusted: true,
  });
  const evidenceId = deterministicUuid(
    `customer-voice:${run.applicationId}:${input.provider}:${externalKeySha256}:${item.updatedAt}:${canonicalSha256(content)}`,
  );
  const provenance: readonly Provenance[] = [
    {
      kind: "upstream",
      source:
        input.provider === googlePlayConsoleProvider
          ? `${input.provider}:reviews.list`
          : `${input.provider}:page`,
      observedAt: seenAt.toISOString(),
      contentSha256: page.responseSha256,
      revision:
        input.provider === googlePlayConsoleProvider
          ? "reviews-v3"
          : "lantern-customer-voice-feed-v1",
    },
    {
      kind: "tool",
      source: `terms:${termsReference}`,
      observedAt: seenAt.toISOString(),
      contentSha256: sha256(termsReference),
      revision: "reference-only",
    },
  ];
  const evidence = parseCompanyDefinition<Evidence>("Evidence", {
    id: evidenceId,
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: seenAt.toISOString(),
    createdBy: { kind: "service", id: customerVoiceCollectorId },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance,
    source: customerVoiceEvidenceSource(input.provider, sourceKind),
    observedAt: item.occurredAt,
    content,
    contentSha256: canonicalSha256(content),
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
  return {
    companyId: run.companyId,
    applicationId: run.applicationId,
    provider: input.provider,
    stream,
    connectionId: connection.id,
    externalKeySha256,
    evidence,
    lifecycle: content.lifecycle,
    sourceUpdatedAt: item.updatedAt,
    seenAt: seenAt.toISOString(),
  };
}

function assertUsableConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
  configuration: ReturnType<typeof ApplicationConfigurationSchema.parse>,
  input: ReturnType<typeof CustomerVoiceCollectionInputSchema.parse>,
): asserts connection is IntegrationConnection {
  if (!connection)
    throw new NonRetryableAgentError("Customer voice connection was not found");
  if (
    connection.scope !== "application" ||
    connection.applicationId !== applicationId
  )
    throw new NonRetryableAgentError(
      "Customer voice connection must belong to the selected application",
    );
  if (
    connection.provider !== input.provider ||
    connection.accountIdentity !== input.expectedAccountIdentity
  )
    throw new NonRetryableAgentError(
      "Customer voice connection identity does not match the request",
    );
  if (
    !connection.enabled ||
    !connection.capabilities.includes(customerVoiceCollectionCapability)
  )
    throw new NonRetryableAgentError(
      "Customer voice collection is not granted by the connection",
    );
  if (input.provider === googlePlayConsoleProvider) {
    if (!connection.grantedScopes.includes(googlePlayPublisherScope))
      throw new NonRetryableAgentError(
        "Google Play connection lacks its publisher read scope",
      );
    if (
      configuration.stores.googlePlayPackage !==
      parseGooglePlayAccountIdentity(connection.accountIdentity).packageName
    )
      throw new NonRetryableAgentError(
        "Google Play package does not match the application product pack",
      );
  } else if (input.provider === customerVoiceFeedProvider) {
    if (!connection.grantedScopes.includes(customerVoiceFeedReadScope))
      throw new NonRetryableAgentError(
        "Customer voice feed connection lacks its read scope",
      );
    if (!connection.secretRef)
      throw new NonRetryableAgentError(
        "Customer voice feed connection lacks its bearer-token secret reference",
      );
  } else {
    if (!connection.grantedScopes.includes(chatwootConversationsReadScope))
      throw new NonRetryableAgentError(
        "Chatwoot connection lacks its conversations read scope",
      );
    if (!connection.secretRef)
      throw new NonRetryableAgentError(
        "Chatwoot connection lacks its API-token secret reference",
      );
  }
}

function assertPage(
  page: CustomerVoicePage,
  provider: string,
  accountIdentity: string,
): void {
  if (page.provider !== provider || page.accountIdentity !== accountIdentity)
    throw new NonRetryableAgentError(
      "Customer voice page escaped its authorized provider or account",
    );
}

function assertTermsReference(raw: string | null): asserts raw is string {
  let url: URL;
  try {
    if (!raw) throw new Error("missing terms reference");
    url = new URL(raw);
  } catch {
    throw new NonRetryableAgentError(
      "Customer voice sensor has no valid terms reference",
    );
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new NonRetryableAgentError(
      "Customer voice sensor terms reference must be credential-free HTTPS",
    );
  }
}
function cursorToken(cursor: CollectionCursor | null): string | null {
  if (!cursor) return null;
  const value = cursor.cursor as { nextPageToken?: unknown };
  return typeof value.nextPageToken === "string" ? value.nextPageToken : null;
}

function successCursor(
  previous: CollectionCursor | null,
  run: Run,
  provider: string,
  stream: string,
  nextPageToken: string | null,
  watermarkAt: string | null,
  now: Date,
  freshnessHours: number,
): CollectionCursor {
  const state = { nextPageToken };
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `collection-cursor:${run.applicationId}:${provider}:${stream}`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? now.toISOString(),
    createdBy: { kind: "service", id: customerVoiceCollectorId },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance: [],
    provider,
    stream,
    cursor: state,
    cursorSha256: canonicalSha256(state),
    watermarkAt,
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: now.toISOString(),
    freshUntil: new Date(
      now.getTime() + freshnessHours * 3_600_000,
    ).toISOString(),
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: now.toISOString(),
    version: (previous?.version ?? 0) + 1,
  });
}

function failureCursor(
  previous: CollectionCursor | null,
  run: Run,
  provider: string,
  stream: string,
  now: Date,
  error: unknown,
): CollectionCursor {
  const state = previous?.cursor ?? { nextPageToken: null };
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `collection-cursor:${run.applicationId}:${provider}:${stream}`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? now.toISOString(),
    createdBy: { kind: "service", id: customerVoiceCollectorId },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance: [],
    provider,
    stream,
    cursor: state,
    cursorSha256: canonicalSha256(state),
    watermarkAt: previous?.watermarkAt ?? null,
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    freshUntil: previous?.freshUntil ?? null,
    status: "failed",
    errorCode:
      error instanceof CustomerVoiceSensorError
        ? `provider_${String(error.statusCode ?? "error")}`
        : "collection_failed",
    errorMessage:
      error instanceof Error
        ? error.message.slice(0, 1_000)
        : "Unknown customer voice collection failure",
    updatedAt: now.toISOString(),
    version: (previous?.version ?? 0) + 1,
  });
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
export { customerVoiceCollectionCapability };
