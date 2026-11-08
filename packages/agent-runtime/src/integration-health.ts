import {
  discoverForumThreads,
  ForumSourceReadError,
  publicForumSourceAuthority,
  resolvePublicForumSourceAuthority,
  type ForumSourceReaderDependencies,
  createGa4ServiceAccountTokenProvider,
  Ga4CollectorError,
  Ga4DataApiCollector,
  ga4Provider,
  ga4ReadOnlyScope,
  type Ga4AccessTokenProvider,
  createSearchConsoleServiceAccountTokenProvider,
  SearchConsoleApiCollector,
  SearchConsoleCollectorError,
  searchConsoleProvider,
  searchConsoleReadOnlyScope,
  type SearchConsoleAccessTokenProvider,
  PageSpeedCollector,
  PageSpeedCollectorError,
  AppleAppStoreConnectCollector,
  AppleStoreCollectorError,
  AppleStoreListingCollector,
  AppleStoreListingError,
  createAppleTokenProvider,
  type AppleTokenProvider,
  createGooglePlayServiceAccountTokenProvider,
  GooglePlayCollector,
  GooglePlayCollectorError,
  type GooglePlayAccessTokenProvider,
  createGooglePlayCloudStorageTokenProvider,
  GooglePlayCloudStorageCollector,
  GooglePlayCloudStorageCollectorError,
  type GooglePlayCloudStorageAccessTokenProvider,
  AppTweakKeywordMetricsClient,
  AppTweakError,
  AppMarketMcpError,
  withStdioAppMarketMcp,
  AsoConnectError,
  withStdioAsoConnect,
  GooglePlayMcpError,
  withStdioGooglePlayMcp,
  DittofeedApiError,
  DittofeedLifecycleDeliveryClient,
  DittofeedCredentialError,
  parseDittofeedCredential,
  type DittofeedCredential,
  MastodonClient,
  MastodonError,
  type MastodonClientOptions,
} from "@lantern/adapters";
import type { IntegrationConnection } from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  ApplicationConfigurationSchema,
  IntegrationConnectionCheckInputSchema,
  SearchConsoleSiteUrlSchema,
  type ApplicationConfiguration,
  AppleAnalyticsAccountIdentitySchema,
  AppleAppAccountIdentitySchema,
  appleAppStoreConnectProvider,
  appleAnalyticsReadScope,
  appleAppMetadataReadScope,
  appleStoreListingCollectionCapability,
  parseAppleAnalyticsAccountIdentity,
  parseAppleAppAccountIdentity,
  GooglePlayAccountIdentitySchema,
  googlePlayConsoleProvider,
  googlePlayPublisherScope,
  googlePlayReportingScope,
  parseGooglePlayAccountIdentity,
  GooglePlayCloudStorageAccountIdentitySchema,
  googlePlayCloudStorageProvider,
  googlePlayCloudStorageReadScope,
  parseGooglePlayCloudStorageAccountIdentity,
  AppTweakAccountIdentitySchema,
  appTweakKeywordMetricsCapability,
  appTweakKeywordMetricsReadScope,
  appTweakProvider,
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketProvider,
  appMarketReadScope,
  asoConnectAdapterRevision,
  AsoConnectAccountIdentitySchema,
  asoConnectCapability,
  asoConnectMetadataReadScope,
  asoConnectMetadataWriteScope,
  asoConnectProvider,
  asoConnectPublicationCapability,
  asoConnectValidationScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayListingCollectionCapability,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayEditCommitScope,
  googlePlayBundleUploadScope,
  googlePlayReleaseSubmissionCapability,
  googlePlayTrackWriteScope,
  dittofeedAdapterRevision,
  lifecycleDeliveryCapability,
  lifecycleDeliveryProvider,
  lifecycleDeliveryScope,
  mastodonProvider,
  mastodonAdapterRevision,
  mastodonPublicationCapability,
  mastodonAccountsReadScope,
  mastodonStatusesReadScope,
  mastodonStatusesWriteScope,
  marketScoutingCapability,
  publicForumProvider,
  publicForumReadScope,
  parseMastodonAccountIdentity,
} from "@lantern/contracts";
import {
  PostgresIntegrationConnectionStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type IntegrationHealthUpdate,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

export const integrationHealthCapability = "integration.health.check";

export type IntegrationHealthChecker = (
  connection: IntegrationConnection,
  applicationId: string,
) => Promise<void>;

export class IntegrationHealthCheckError extends Error {
  override readonly name = "IntegrationHealthCheckError";
  constructor(
    readonly kind:
      | "authentication"
      | "authorization_scope"
      | "rate_limit"
      | "configuration"
      | "outage",
    readonly retryAt: Date | null = null,
    options?: ErrorOptions,
  ) {
    super(kind, options);
  }
}

export class IntegrationHealthCheckerRegistry {
  private readonly checkers = new Map<string, IntegrationHealthChecker>();
  register(provider: string, checker: IntegrationHealthChecker): void {
    if (this.checkers.has(provider))
      throw new Error(`Integration checker already registered: ${provider}`);
    this.checkers.set(provider, checker);
  }
  resolve(provider: string): IntegrationHealthChecker | undefined {
    return this.checkers.get(provider);
  }
}

export function normalizeIntegrationHealthError(
  error: unknown,
): IntegrationHealthUpdate {
  if (error instanceof IntegrationHealthCheckError) {
    const mapped = {
      authentication: [
        "expired",
        "provider_authentication_failed",
        "Provider credentials are expired or invalid.",
      ],
      authorization_scope: [
        "under_scoped",
        "provider_scope_insufficient",
        "Provider access does not grant all required scopes.",
      ],
      rate_limit: [
        "rate_limited",
        "provider_rate_limited",
        "Provider rate limit was reached.",
      ],
      configuration: [
        "misconfigured",
        "provider_configuration_invalid",
        "Provider connection configuration is incomplete or invalid.",
      ],
      outage: [
        "unavailable",
        "provider_unavailable",
        "Provider is temporarily unavailable.",
      ],
    } as const;
    const [status, code, message] = mapped[error.kind];
    return { status, code, message, retryAt: error.retryAt };
  }
  return {
    status: "unavailable",
    code: "provider_unavailable",
    message: "Provider is temporarily unavailable.",
    retryAt: null,
  };
}

export function createIntegrationHealthHandler(dependencies: {
  store: IntegrationConnectionStore;
  registry: IntegrationHealthCheckerRegistry;
  logger?: LanternLogger;
}): AgentCapabilityHandler {
  return async ({ run, progress }) => {
    const { connectionId } = IntegrationConnectionCheckInputSchema.parse(
      run.input,
    );
    const connection = await dependencies.store.markChecking(
      run.applicationId,
      connectionId,
    );
    await progress({
      stage: "integration_health_started",
      connectionId,
      provider: connection.provider,
    });
    const checker = dependencies.registry.resolve(connection.provider);
    let health: IntegrationHealthUpdate;
    if (!checker) {
      health = normalizeIntegrationHealthError(
        new IntegrationHealthCheckError("configuration"),
      );
    } else {
      try {
        await checker(connection, run.applicationId);
        health = {
          status: "healthy",
          code: "provider_healthy",
          message: "Provider connection is healthy.",
          retryAt: null,
        };
      } catch (error) {
        health = normalizeIntegrationHealthError(error);
        dependencies.logger?.warn(
          {
            err: normalizeError(error),
            eventType: "integration_health.check_failed",
            applicationId: run.applicationId,
            companyId: run.companyId,
            connectionId,
            provider: connection.provider,
            healthCode: health.code,
          },
          "Integration health check failed; recorded the degraded state",
        );
      }
    }
    const updated = await dependencies.store.recordHealth(
      run.applicationId,
      connectionId,
      health,
    );
    await progress({
      stage: "integration_health_completed",
      connectionId,
      status: updated.health.status,
    });
    return {
      connectionId,
      provider: updated.provider,
      health: updated.health,
      lastCheckedAt: updated.lastCheckedAt,
    };
  };
}

export function createDittofeedIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  timeoutMs: number;
  logger?: LanternLogger;
  verify?: (
    credential: DittofeedCredential,
    signal: AbortSignal,
  ) => Promise<void>;
}): IntegrationHealthChecker {
  const verify =
    dependencies.verify ??
    ((credential, signal) =>
      new DittofeedLifecycleDeliveryClient(dependencies.timeoutMs).verify(
        credential,
        signal,
      ));
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== lifecycleDeliveryProvider ||
      connection.manifestRevision !== dittofeedAdapterRevision ||
      !connection.capabilities.includes(lifecycleDeliveryCapability) ||
      !connection.grantedScopes.includes(lifecycleDeliveryScope) ||
      !connection.secretRef
    ) {
      throw new IntegrationHealthCheckError("configuration");
    }
    let credential;
    try {
      credential = parseDittofeedCredential(
        resolveSecret(dependencies.environment, {
          name: connection.secretRef,
        }).reveal(),
      );
    } catch (error) {
      if (
        error instanceof SecretResolutionError ||
        error instanceof DittofeedCredentialError
      ) {
        throw new IntegrationHealthCheckError("configuration", null, {
          cause: error,
        });
      }
      throw error;
    }
    try {
      await verify(credential, AbortSignal.timeout(dependencies.timeoutMs));
    } catch (error) {
      if (!(error instanceof DittofeedApiError)) throw error;
      throw new IntegrationHealthCheckError(
        error.kind === "unauthorized"
          ? "authentication"
          : error.kind === "rate_limited"
            ? "rate_limit"
            : error.kind === "timeout" || error.kind === "network"
              ? "outage"
              : "configuration",
        null,
        { cause: error },
      );
    }
  };
}

export function registerIntegrationHealthCapabilities(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  pageSpeedTimeoutMs: number,
  ga4TimeoutMs: number,
  searchConsoleTimeoutMs: number,
  appStoreConnectTimeoutMs: number,
  appTweakTimeoutMs: number,
  appMarketMcpCommand: string | undefined,
  appMarketMcpTimeoutMs: number,
  asoConnectCommand: string | undefined,
  asoConnectNodeCommand: string | undefined,
  asoConnectTimeoutMs: number,
  googlePlayMcpCommand: string | undefined,
  googlePlayMcpConfigPath: string | undefined,
  googlePlayTimeoutMs: number,
  googlePlayExportTimeoutMs: number,
  dittofeedTimeoutMs: number,
  mastodonTimeoutMs: number,
  logger: LanternLogger,
): void {
  const store = new PostgresIntegrationConnectionStore(database.sql);
  const registry = new IntegrationHealthCheckerRegistry();
  registry.register(
    "google-pagespeed-insights",
    createPageSpeedIntegrationHealthChecker({
      environment,
      pageSpeedTimeoutMs,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
    }),
  );
  registry.register(
    ga4Provider,
    createGa4IntegrationHealthChecker({
      environment,
      ga4TimeoutMs,
      logger,
    }),
  );
  registry.register(
    searchConsoleProvider,
    createSearchConsoleIntegrationHealthChecker({
      environment,
      searchConsoleTimeoutMs,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
    }),
  );
  registry.register(
    appleAppStoreConnectProvider,
    createAppleStoreIntegrationHealthChecker({
      environment,
      appStoreConnectTimeoutMs,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
    }),
  );
  registry.register(
    appTweakProvider,
    createAppTweakIntegrationHealthChecker({
      environment,
      appTweakTimeoutMs,
      logger,
    }),
  );
  registry.register(
    appMarketProvider,
    createAppMarketIntegrationHealthChecker({
      ...(appMarketMcpCommand ? { command: appMarketMcpCommand } : {}),
      timeoutMs: appMarketMcpTimeoutMs,
      logger,
    }),
  );
  registry.register(
    asoConnectProvider,
    createAsoConnectIntegrationHealthChecker({
      environment,
      ...(asoConnectCommand ? { command: asoConnectCommand } : {}),
      ...(asoConnectNodeCommand ? { nodeCommand: asoConnectNodeCommand } : {}),
      timeoutMs: asoConnectTimeoutMs,
      logger,
    }),
  );
  registry.register(
    googlePlayMcpProvider,
    createGooglePlayMcpIntegrationHealthChecker({
      environment,
      ...(googlePlayMcpCommand ? { command: googlePlayMcpCommand } : {}),
      ...(googlePlayMcpConfigPath
        ? { configPath: googlePlayMcpConfigPath }
        : {}),
      timeoutMs: googlePlayTimeoutMs,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
    }),
  );
  registry.register(
    googlePlayConsoleProvider,
    createGooglePlayIntegrationHealthChecker({
      environment,
      googlePlayTimeoutMs,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
    }),
  );
  registry.register(
    googlePlayCloudStorageProvider,
    createGooglePlayCloudStorageIntegrationHealthChecker({
      environment,
      googlePlayExportTimeoutMs,
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration FROM application_configurations
           WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
    }),
  );
  registry.register(
    lifecycleDeliveryProvider,
    createDittofeedIntegrationHealthChecker({
      environment,
      timeoutMs: dittofeedTimeoutMs,
      logger,
    }),
  );
  registry.register(
    mastodonProvider,
    createMastodonIntegrationHealthChecker({
      environment,
      mastodonTimeoutMs,
      logger,
    }),
  );
  registry.register(
    publicForumProvider,
    createPublicForumIntegrationHealthChecker(),
  );
  runtime.register(
    integrationHealthCapability,
    createIntegrationHealthHandler({ store, registry, logger }),
  );
}

export function createPublicForumIntegrationHealthChecker(
  dependencies: {
    readerDependencies?: ForumSourceReaderDependencies;
  } = {},
): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== publicForumProvider ||
      connection.manifestRevision !== publicForumSourceAuthority.revision ||
      connection.secretRef !== null ||
      !connection.capabilities.includes(marketScoutingCapability) ||
      !connection.grantedScopes.includes(publicForumReadScope)
    )
      throw new IntegrationHealthCheckError("configuration");
    const authority = resolvePublicForumSourceAuthority({
      source: {
        sourceId: publicForumSourceAuthority.sourceId,
        provider: publicForumProvider,
        allowedHosts: ["permies.com"],
        discoveryUrls: [...publicForumSourceAuthority.discoveryUrls],
      },
      connectionOrigin: connection.accountIdentity,
    });
    if (authority.status !== "eligible")
      throw new IntegrationHealthCheckError("configuration");
    const [discoveryUrl] = authority.discoveryUrls;
    if (!discoveryUrl) throw new IntegrationHealthCheckError("configuration");
    try {
      await discoverForumThreads({
        source: {
          applicationId,
          sourceId: authority.sourceId,
          allowedHost: authority.allowedHost,
          accessStatus: "public",
          termsStatus: authority.termsStatus,
          robotsStatus: authority.robotsStatus,
          sourceRevision: authority.sourceRevision,
          sourceAuthoritySha256: authority.sourceAuthoritySha256,
          query: "public forum health check",
          discoveryUrls: authority.discoveryUrls,
          threadPathPrefix: authority.threadPathPrefix,
          allowedPathPrefixes: authority.allowedPathPrefixes,
        },
        discoveryUrl,
        ...(dependencies.readerDependencies
          ? { dependencies: dependencies.readerDependencies }
          : {}),
      });
    } catch (error) {
      if (error instanceof ForumSourceReadError) {
        const configurationFailure =
          error.reason === "eligibility_blocked" ||
          error.reason === "invalid_url" ||
          error.reason === "host_not_allowed" ||
          (error.reason === "http_status" &&
            [401, 403, 404].includes(error.statusCode ?? 0));
        throw new IntegrationHealthCheckError(
          configurationFailure ? "configuration" : "outage",
          null,
          { cause: error },
        );
      }
      throw error;
    }
  };
}

export function createMastodonIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  mastodonTimeoutMs: number;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
  dnsLookup?: MastodonClientOptions["dnsLookup"];
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== mastodonProvider ||
      connection.manifestRevision !== mastodonAdapterRevision ||
      !connection.secretRef ||
      !connection.capabilities.includes(mastodonPublicationCapability)
    )
      throw new IntegrationHealthCheckError("configuration");
    let identity: { host: string; accountId: string };
    try {
      identity = parseMastodonAccountIdentity(connection.accountIdentity);
    } catch (error) {
      throw new IntegrationHealthCheckError("configuration", null, {
        cause: error,
      });
    }
    if (
      !connection.grantedScopes.includes(mastodonAccountsReadScope) ||
      !connection.grantedScopes.includes(mastodonStatusesReadScope) ||
      !connection.grantedScopes.includes(mastodonStatusesWriteScope)
    )
      throw new IntegrationHealthCheckError("authorization_scope");
    let secret: string;
    try {
      secret = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new IntegrationHealthCheckError("authentication", null, {
          cause: error,
        });
      throw error;
    }
    try {
      const account = await new MastodonClient(identity.host, secret, {
        timeoutMs: dependencies.mastodonTimeoutMs,
        ...(dependencies.fetchImplementation
          ? { fetchImpl: dependencies.fetchImplementation }
          : {}),
        ...(dependencies.dnsLookup
          ? { dnsLookup: dependencies.dnsLookup }
          : {}),
      }).verifyCredentials();
      if (account.id !== identity.accountId)
        throw new IntegrationHealthCheckError("configuration");
    } catch (error) {
      if (error instanceof IntegrationHealthCheckError) throw error;
      if (error instanceof MastodonError) {
        const kind =
          error.kind === "network" ||
          error.kind === "dns" ||
          error.kind === "unreachable"
            ? "outage"
            : error.kind === "integrity"
              ? "configuration"
              : error.kind;
        const retryAt =
          error.retryAfterMs !== null
            ? new Date(Date.now() + error.retryAfterMs)
            : null;
        throw new IntegrationHealthCheckError(kind, retryAt, { cause: error });
      }
      throw new IntegrationHealthCheckError("outage", null, { cause: error });
    }
  };
}

export function createAppMarketIntegrationHealthChecker(dependencies: {
  command?: string;
  timeoutMs: number;
  logger?: LanternLogger;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== appMarketProvider ||
      connection.secretRef !== null ||
      connection.accountIdentity !== appMarketAccountIdentity ||
      connection.manifestRevision !== appMarketAdapterRevision ||
      !connection.capabilities.includes(appMarketCollectionCapability)
    ) {
      throw new IntegrationHealthCheckError("configuration");
    }
    if (!connection.grantedScopes.includes(appMarketReadScope)) {
      throw new IntegrationHealthCheckError("authorization_scope");
    }
    if (!dependencies.command) {
      throw new IntegrationHealthCheckError("configuration");
    }

    try {
      await withStdioAppMarketMcp(
        {
          command: dependencies.command,
          timeoutMs: dependencies.timeoutMs,
          ...(dependencies.logger ? { logger: dependencies.logger } : {}),
        },
        async (client) => client.verify(),
      );
    } catch (error) {
      if (!(error instanceof AppMarketMcpError)) throw error;
      const kind = error.retryable ? "outage" : "configuration";
      throw new IntegrationHealthCheckError(kind, null, { cause: error });
    }
  };
}

export function createAsoConnectIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  command?: string;
  nodeCommand?: string;
  timeoutMs: number;
  logger?: LanternLogger;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== asoConnectProvider ||
      !AsoConnectAccountIdentitySchema.safeParse(connection.accountIdentity)
        .success ||
      connection.manifestRevision !== asoConnectAdapterRevision ||
      (!connection.capabilities.includes(asoConnectCapability) &&
        !connection.capabilities.includes(asoConnectPublicationCapability))
    ) {
      throw new IntegrationHealthCheckError("configuration");
    }
    if (!connection.grantedScopes.includes(asoConnectValidationScope)) {
      throw new IntegrationHealthCheckError("authorization_scope");
    }
    if (
      connection.capabilities.includes(asoConnectPublicationCapability) &&
      (!connection.grantedScopes.includes(asoConnectMetadataReadScope) ||
        !connection.grantedScopes.includes(asoConnectMetadataWriteScope) ||
        !connection.secretRef)
    ) {
      throw new IntegrationHealthCheckError("authorization_scope");
    }
    const needsCredentials = connection.grantedScopes.includes(
      asoConnectMetadataReadScope,
    );
    if (
      needsCredentials !== Boolean(connection.secretRef) ||
      !dependencies.command
    ) {
      throw new IntegrationHealthCheckError("configuration");
    }
    let secretJson: string | undefined;
    if (connection.secretRef) {
      try {
        secretJson = resolveSecret(dependencies.environment, {
          name: connection.secretRef,
        }).reveal();
      } catch (error) {
        if (error instanceof SecretResolutionError) {
          throw new IntegrationHealthCheckError("configuration", null, {
            cause: error,
          });
        }
        throw error;
      }
    }
    try {
      await withStdioAsoConnect(
        {
          command: dependencies.command,
          timeoutMs: dependencies.timeoutMs,
          ...(secretJson ? { secretJson } : {}),
          ...(dependencies.nodeCommand
            ? { nodeCommand: dependencies.nodeCommand }
            : {}),
          ...(dependencies.logger ? { logger: dependencies.logger } : {}),
        },
        async (client) => client.verify(),
      );
    } catch (error) {
      if (!(error instanceof AsoConnectError)) throw error;
      throw new IntegrationHealthCheckError(
        error.retryable ? "outage" : "configuration",
        null,
        { cause: error },
      );
    }
  };
}

export function createAppTweakIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  appTweakTimeoutMs: number;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== appTweakProvider ||
      !connection.secretRef ||
      !AppTweakAccountIdentitySchema.safeParse(connection.accountIdentity)
        .success ||
      !connection.capabilities.includes(appTweakKeywordMetricsCapability)
    ) {
      throw new IntegrationHealthCheckError("configuration");
    }
    if (!connection.grantedScopes.includes(appTweakKeywordMetricsReadScope)) {
      throw new IntegrationHealthCheckError("authorization_scope");
    }

    let apiKey: string;
    try {
      apiKey = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError) {
        throw new IntegrationHealthCheckError("authentication", null, {
          cause: error,
        });
      }
      throw error;
    }

    try {
      await new AppTweakKeywordMetricsClient(
        apiKey,
        dependencies.appTweakTimeoutMs,
        dependencies.fetchImplementation ?? fetch,
        dependencies.logger,
      ).verify();
    } catch (error) {
      if (!(error instanceof AppTweakError)) throw error;
      const kind =
        error.kind === "authentication"
          ? "authentication"
          : error.kind === "authorization"
            ? "authorization_scope"
            : error.kind === "rate_limit"
              ? "rate_limit"
              : error.retryable
                ? "outage"
                : "configuration";
      throw new IntegrationHealthCheckError(kind, null, { cause: error });
    }
  };
}

export function createGooglePlayCloudStorageIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  googlePlayExportTimeoutMs: number;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
  tokenProviderFor?: (
    credentials: string,
  ) => GooglePlayCloudStorageAccessTokenProvider;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== googlePlayCloudStorageProvider ||
      !connection.secretRef ||
      !GooglePlayCloudStorageAccountIdentitySchema.safeParse(
        connection.accountIdentity,
      ).success ||
      !connection.capabilities.includes("measurement.collect.store_reports")
    )
      throw new IntegrationHealthCheckError("configuration");
    if (!connection.grantedScopes.includes(googlePlayCloudStorageReadScope))
      throw new IntegrationHealthCheckError("authorization_scope");
    const configuration = ApplicationConfigurationSchema.parse(
      await dependencies.loadConfiguration(applicationId),
    );
    const { packageName } = parseGooglePlayCloudStorageAccountIdentity(
      connection.accountIdentity,
    );
    if (configuration.stores.googlePlayPackage !== packageName)
      throw new IntegrationHealthCheckError("configuration");
    let secret: string;
    try {
      secret = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      throw new IntegrationHealthCheckError("configuration", null, {
        cause: error,
      });
    }
    try {
      const tokenProvider = dependencies.tokenProviderFor
        ? dependencies.tokenProviderFor(secret)
        : createGooglePlayCloudStorageTokenProvider(secret);
      await new GooglePlayCloudStorageCollector(
        tokenProvider,
        dependencies.googlePlayExportTimeoutMs,
        dependencies.fetchImplementation ?? fetch,
        dependencies.logger?.child({ component: "google-play-cloud-storage" }),
      ).verifyAccount(connection.accountIdentity);
    } catch (error) {
      if (error instanceof GooglePlayCloudStorageCollectorError) {
        const kind =
          error.kind === "account_mismatch" ||
          error.kind === "integrity" ||
          error.kind === "cardinality"
            ? "configuration"
            : error.kind;
        throw new IntegrationHealthCheckError(kind, error.retryAt, {
          cause: error,
        });
      }
      throw new IntegrationHealthCheckError("outage", null, { cause: error });
    }
  };
}

export function createGooglePlayMcpIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  command?: string;
  configPath?: string;
  timeoutMs: number;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    const publishing = connection.capabilities.includes(
      googlePlayListingPublicationCapability,
    );
    const releaseSubmission = connection.capabilities.includes(
      googlePlayReleaseSubmissionCapability,
    );
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== googlePlayMcpProvider ||
      !connection.secretRef ||
      !GooglePlayAccountIdentitySchema.safeParse(connection.accountIdentity)
        .success ||
      connection.manifestRevision !== googlePlayMcpAdapterRevision ||
      (!connection.capabilities.includes(
        googlePlayListingCollectionCapability,
      ) &&
        !publishing &&
        !releaseSubmission) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope)
    )
      throw new IntegrationHealthCheckError("configuration");
    if (
      publishing &&
      (!connection.grantedScopes.includes(googlePlayListingWriteScope) ||
        !connection.grantedScopes.includes(googlePlayEditCommitScope))
    )
      throw new IntegrationHealthCheckError("authorization_scope");
    if (
      releaseSubmission &&
      (!connection.grantedScopes.includes(googlePlayBundleUploadScope) ||
        !connection.grantedScopes.includes(googlePlayTrackWriteScope) ||
        !connection.grantedScopes.includes(googlePlayEditCommitScope))
    )
      throw new IntegrationHealthCheckError("authorization_scope");
    if (!dependencies.command)
      throw new IntegrationHealthCheckError("configuration");
    const configuration = ApplicationConfigurationSchema.parse(
      await dependencies.loadConfiguration(applicationId),
    );
    const { packageName } = parseGooglePlayAccountIdentity(
      connection.accountIdentity,
    );
    if (
      configuration.stores.googlePlayPackage !== packageName ||
      configuration.packageIdentifiers.androidPackageName !== packageName
    )
      throw new IntegrationHealthCheckError("configuration");
    let serviceAccountJson: string;
    try {
      serviceAccountJson = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      throw new IntegrationHealthCheckError("configuration", null, {
        cause: error,
      });
    }
    try {
      await withStdioGooglePlayMcp(
        {
          command: dependencies.command,
          serviceAccountJson,
          timeoutMs: dependencies.timeoutMs,
          ...(dependencies.configPath
            ? { configPath: dependencies.configPath }
            : {}),
          ...(dependencies.logger ? { logger: dependencies.logger } : {}),
        },
        (client) => client.collect(packageName),
      );
    } catch (error) {
      if (error instanceof GooglePlayMcpError) {
        const kind =
          error.kind === "configuration" || error.kind === "contract"
            ? "configuration"
            : "outage";
        throw new IntegrationHealthCheckError(kind, null, { cause: error });
      }
      throw new IntegrationHealthCheckError("outage", null, { cause: error });
    }
  };
}

export function createGooglePlayIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  googlePlayTimeoutMs: number;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
  tokenProviderFor?: (credentials: string) => GooglePlayAccessTokenProvider;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== googlePlayConsoleProvider ||
      !connection.secretRef ||
      !GooglePlayAccountIdentitySchema.safeParse(connection.accountIdentity)
        .success ||
      !connection.capabilities.includes("measurement.collect.store_reports")
    )
      throw new IntegrationHealthCheckError("configuration");
    if (
      !connection.grantedScopes.includes(googlePlayReportingScope) ||
      !connection.grantedScopes.includes(googlePlayPublisherScope)
    )
      throw new IntegrationHealthCheckError("authorization_scope");
    const configuration = ApplicationConfigurationSchema.parse(
      await dependencies.loadConfiguration(applicationId),
    );
    const { packageName } = parseGooglePlayAccountIdentity(
      connection.accountIdentity,
    );
    if (configuration.stores.googlePlayPackage !== packageName)
      throw new IntegrationHealthCheckError("configuration");
    let secret: string;
    try {
      secret = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      throw new IntegrationHealthCheckError("configuration", null, {
        cause: error,
      });
    }
    try {
      const tokenProvider = dependencies.tokenProviderFor
        ? dependencies.tokenProviderFor(secret)
        : createGooglePlayServiceAccountTokenProvider(secret);
      await new GooglePlayCollector(
        tokenProvider,
        dependencies.googlePlayTimeoutMs,
        dependencies.fetchImplementation ?? fetch,
        dependencies.logger?.child({ component: "google-play" }),
      ).verifyAccount(connection.accountIdentity);
    } catch (error) {
      if (error instanceof GooglePlayCollectorError) {
        const kind =
          error.kind === "account_mismatch" ||
          error.kind === "integrity" ||
          error.kind === "cardinality"
            ? "configuration"
            : error.kind;
        throw new IntegrationHealthCheckError(kind, error.retryAt, {
          cause: error,
        });
      }
      throw new IntegrationHealthCheckError("outage", null, { cause: error });
    }
  };
}

export function createAppleStoreIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  appStoreConnectTimeoutMs: number;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
  tokenProviderFor?: (credentials: string) => AppleTokenProvider;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    const analyticsIdentity = AppleAnalyticsAccountIdentitySchema.safeParse(
      connection.accountIdentity,
    ).success;
    const listingIdentity = AppleAppAccountIdentitySchema.safeParse(
      connection.accountIdentity,
    ).success;
    const authorizedPurpose =
      (analyticsIdentity &&
        connection.capabilities.includes("measurement.collect.store_reports") &&
        connection.grantedScopes.includes(appleAnalyticsReadScope)) ||
      (listingIdentity &&
        connection.capabilities.includes(
          appleStoreListingCollectionCapability,
        ) &&
        connection.grantedScopes.includes(appleAppMetadataReadScope));
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      connection.provider !== appleAppStoreConnectProvider ||
      !connection.secretRef ||
      !authorizedPurpose
    )
      throw new IntegrationHealthCheckError("configuration");
    const configuration = ApplicationConfigurationSchema.parse(
      await dependencies.loadConfiguration(applicationId),
    );
    const identity = analyticsIdentity
      ? parseAppleAnalyticsAccountIdentity(connection.accountIdentity)
      : parseAppleAppAccountIdentity(connection.accountIdentity);
    if (configuration.stores.appleAppId !== identity.appId)
      throw new IntegrationHealthCheckError("configuration");
    let secret: string;
    try {
      secret = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      throw new IntegrationHealthCheckError("configuration", null, {
        cause: error,
      });
    }
    try {
      const tokenProvider = dependencies.tokenProviderFor
        ? dependencies.tokenProviderFor(secret)
        : createAppleTokenProvider(secret);
      if (analyticsIdentity)
        await new AppleAppStoreConnectCollector(
          tokenProvider,
          dependencies.appStoreConnectTimeoutMs,
          dependencies.fetchImplementation ?? fetch,
          dependencies.logger?.child({ component: "apple-app-store-connect" }),
        ).verifyAccount(connection.accountIdentity);
      else
        await new AppleStoreListingCollector(
          tokenProvider,
          dependencies.appStoreConnectTimeoutMs,
          dependencies.fetchImplementation ?? fetch,
          dependencies.logger?.child({ component: "apple-store-listing" }),
        ).verifyAccount(identity.appId);
    } catch (error) {
      if (error instanceof AppleStoreCollectorError) {
        const kind =
          error.kind === "account_mismatch" ||
          error.kind === "integrity" ||
          error.kind === "cardinality"
            ? "configuration"
            : error.kind;
        throw new IntegrationHealthCheckError(kind, error.retryAt, {
          cause: error,
        });
      }
      if (error instanceof AppleStoreListingError) {
        const kind =
          error.kind === "account_mismatch" || error.kind === "contract"
            ? "configuration"
            : error.kind;
        throw new IntegrationHealthCheckError(kind, null, { cause: error });
      }
      throw new IntegrationHealthCheckError("outage", null, { cause: error });
    }
  };
}

export function createSearchConsoleIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  searchConsoleTimeoutMs: number;
  loadConfiguration(applicationId: string): Promise<unknown>;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
  tokenProviderFor?: (credentials: string) => SearchConsoleAccessTokenProvider;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.secretRef ||
      !SearchConsoleSiteUrlSchema.safeParse(connection.accountIdentity).success
    )
      throw new IntegrationHealthCheckError("configuration");
    if (!connection.capabilities.includes("measurement.collect.search_console"))
      throw new IntegrationHealthCheckError("configuration");
    if (!connection.grantedScopes.includes(searchConsoleReadOnlyScope))
      throw new IntegrationHealthCheckError("authorization_scope");
    let configuration: ApplicationConfiguration;
    try {
      configuration = ApplicationConfigurationSchema.parse(
        await dependencies.loadConfiguration(applicationId),
      );
    } catch (error) {
      throw new IntegrationHealthCheckError("configuration", null, {
        cause: error,
      });
    }
    if (
      configuration.analytics.searchConsoleSiteUrl !==
        connection.accountIdentity ||
      !new Set([
        configuration.hosts.primary,
        ...configuration.hosts.additional,
      ]).has(searchConsoleSiteHost(connection.accountIdentity))
    )
      throw new IntegrationHealthCheckError("configuration");
    let credentials: string;
    try {
      credentials = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new IntegrationHealthCheckError("configuration", null, {
          cause: error,
        });
      throw error;
    }
    try {
      await new SearchConsoleApiCollector(
        dependencies.tokenProviderFor?.(credentials) ??
          createSearchConsoleServiceAccountTokenProvider(credentials),
        dependencies.searchConsoleTimeoutMs,
        dependencies.fetchImplementation ?? fetch,
        dependencies.logger,
      ).verifySite(connection.accountIdentity);
    } catch (error) {
      if (error instanceof SearchConsoleCollectorError) {
        const kind =
          error.kind === "authentication"
            ? "authentication"
            : error.kind === "authorization_scope"
              ? "authorization_scope"
              : error.kind === "rate_limit"
                ? "rate_limit"
                : error.kind === "configuration" ||
                    error.kind === "property_mismatch" ||
                    error.kind === "cardinality"
                  ? "configuration"
                  : "outage";
        throw new IntegrationHealthCheckError(kind, error.retryAt, {
          cause: error,
        });
      }
      throw error;
    }
  };
}

function searchConsoleSiteHost(siteUrl: string): string {
  return siteUrl.startsWith("sc-domain:")
    ? siteUrl.slice("sc-domain:".length)
    : new URL(siteUrl).hostname;
}

export function createGa4IntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  ga4TimeoutMs: number;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
  tokenProviderFor?: (credentials: string) => Ga4AccessTokenProvider;
  now?: () => Date;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (
      connection.scope !== "application" ||
      connection.applicationId !== applicationId ||
      !connection.secretRef ||
      !/^properties\/[1-9][0-9]*$/.test(connection.accountIdentity)
    )
      throw new IntegrationHealthCheckError("configuration");
    if (!connection.grantedScopes.includes(ga4ReadOnlyScope))
      throw new IntegrationHealthCheckError("authorization_scope");
    let credentials: string;
    try {
      credentials = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new IntegrationHealthCheckError("configuration", null, {
          cause: error,
        });
      throw error;
    }
    const yesterday = new Date(dependencies.now?.() ?? new Date());
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const date = yesterday.toISOString().slice(0, 10);
    try {
      await new Ga4DataApiCollector(
        dependencies.tokenProviderFor?.(credentials) ??
          createGa4ServiceAccountTokenProvider(credentials),
        dependencies.ga4TimeoutMs,
        dependencies.fetchImplementation ?? fetch,
        dependencies.logger,
      ).collect({
        property: connection.accountIdentity,
        startDate: date,
        endDate: date,
        metrics: ["activeUsers"],
        dimensions: [],
        dataStreamIds: [],
        conversionEvents: [],
        rowLimit: 1,
      });
    } catch (error) {
      if (error instanceof Ga4CollectorError) {
        const kind =
          error.kind === "authentication"
            ? "authentication"
            : error.kind === "authorization_scope"
              ? "authorization_scope"
              : error.kind === "rate_limit"
                ? "rate_limit"
                : error.kind === "configuration" || error.kind === "cardinality"
                  ? "configuration"
                  : "outage";
        throw new IntegrationHealthCheckError(kind, error.retryAt, {
          cause: error,
        });
      }
      throw error;
    }
  };
}

export function createPageSpeedIntegrationHealthChecker(dependencies: {
  environment: NodeJS.ProcessEnv;
  pageSpeedTimeoutMs: number;
  logger?: LanternLogger;
  fetchImplementation?: typeof fetch;
  loadConfiguration(applicationId: string): Promise<unknown>;
}): IntegrationHealthChecker {
  return async (connection, applicationId) => {
    if (!connection.secretRef)
      throw new IntegrationHealthCheckError("configuration");
    let apiKey: string;
    try {
      apiKey = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new IntegrationHealthCheckError("configuration", null, {
          cause: error,
        });
      throw error;
    }
    const configuration = (await dependencies.loadConfiguration(
      applicationId,
    )) as { hosts?: { primary?: unknown }; publicHost?: unknown } | undefined;
    const host = configuration?.hosts?.primary ?? configuration?.publicHost;
    if (typeof host !== "string" || host.length === 0)
      throw new IntegrationHealthCheckError("configuration");
    try {
      await new PageSpeedCollector(
        apiKey,
        dependencies.pageSpeedTimeoutMs,
        dependencies.fetchImplementation ?? fetch,
        dependencies.logger,
      ).collect(`https://${host}/`, "mobile");
    } catch (error) {
      if (error instanceof PageSpeedCollectorError) {
        const kind =
          error.statusCode === 429
            ? "rate_limit"
            : error.statusCode === 401 || error.statusCode === 403
              ? "authentication"
              : error.retryable
                ? "outage"
                : "configuration";
        throw new IntegrationHealthCheckError(kind, null, { cause: error });
      }
      throw error;
    }
  };
}
