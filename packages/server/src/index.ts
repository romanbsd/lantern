import { createServer, type Server } from "node:http";
import {
  AgentRunCoordinator,
  PgBossAgentTransport,
} from "@lantern/agent-runtime";
import {
  unifapiProvider,
  unifapiPublicDataCapability,
  unifapiPublicDataScope,
  unifapiPublicDataTool,
} from "@lantern/contracts";
import {
  createDatabaseClient,
  PostgresAuditStore,
  PostgresOpenSoulTaskStore,
  PostgresRunStore,
  type DatabaseClient,
} from "@lantern/db";
import {
  closeHttpServer,
  createLogger,
  installProcessLifecycle,
  listenHttpServer,
  normalizeError,
  runCleanupSteps,
  startTelemetry,
  type TelemetryRuntime,
} from "@lantern/observability";
import { createApp } from "./app.js";
import { materializeSecretEnvironment } from "@lantern/config";
import {
  MemoryProjectionOperations,
  MnemonDerivedMemoryBackend,
  PostgresCompanyMemory,
  RankedCompanyMemory,
  mnemonBackendOptionsFromEnv,
} from "@lantern/memory";
import { createAuth } from "./auth.js";
import {
  createSmtpAuthEmailSender,
  type ManagedAuthEmailSender,
} from "./auth-email.js";
import { loadConfig } from "./config.js";
import { OpenSoulTaskService } from "./opensoul-task-service.js";

const logger = createLogger({ service: "lantern-server", level: "info" });

type ServerResources = {
  database: DatabaseClient;
  runTransport: PgBossAgentTransport;
  server: Server;
  memoryBackend: MnemonDerivedMemoryBackend;
  telemetry: TelemetryRuntime;
  marketScoutingReconcileTimer: ReturnType<typeof setInterval>;
  authEmail?: ManagedAuthEmailSender;
};

let resources: ServerResources | undefined;
let shuttingDown = false;

async function main(): Promise<void> {
  const environment = materializeSecretEnvironment(process.env, [
    { name: "DATABASE_URL" },
    { name: "BETTER_AUTH_SECRET", minLength: 32 },
    { name: "LANTERN_AUTH_SMTP_URL", required: false },
    { name: "LANTERN_CMS_COMMAND_SECRET", minLength: 32 },
    {
      name: "LANTERN_CMS_COMMAND_PREVIOUS_SECRET",
      minLength: 32,
      required: false,
    },
    { name: "LANTERN_OPENSOUL_SIGNING_SECRET", minLength: 32 },
    {
      name: "LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET",
      minLength: 32,
      required: false,
    },
    { name: "LANTERN_MNEMON_EMBED_API_KEY", required: false },
  ]);
  const config = loadConfig(environment);
  logger.level = config.logLevel;
  const telemetry = startTelemetry({
    service: "lantern-server",
    environment: config.nodeEnv,
    metricsHost: config.metricsHost,
    metricsPort: config.metricsPort,
    ...(config.otlpTraceEndpoint
      ? { otlpTraceEndpoint: config.otlpTraceEndpoint }
      : {}),
    disabled: config.telemetryDisabled,
  });
  const database = createDatabaseClient(config.databaseUrl);
  const audit = new PostgresAuditStore(database.sql);
  const runTransport = PgBossAgentTransport.fromConnectionString(
    config.databaseUrl,
    logger.child({ component: "pg-boss" }),
    { migrate: false, supervise: false },
  );
  const memoryBackend = new MnemonDerivedMemoryBackend(
    mnemonBackendOptionsFromEnv(
      environment,
      logger.child({ component: "mnemon" }),
      database.pool,
    ),
  );
  let authEmail: ManagedAuthEmailSender | undefined;
  try {
    if (config.authEmail)
      authEmail = createSmtpAuthEmailSender({
        ...config.authEmail,
        publicUrl: config.publicUrl,
        nodeEnv: config.nodeEnv,
        logger: logger.child({ component: "auth-email" }),
      });
    await runTransport.start();
    const runControl = new AgentRunCoordinator(
      new PostgresRunStore(database.sql),
      runTransport,
    );
    const openSoulTaskStore = new PostgresOpenSoulTaskStore(database.sql);
    const openSoulTaskService = new OpenSoulTaskService(
      openSoulTaskStore,
      runControl,
      logger,
    );
    await openSoulTaskService.recoverPending();
    const auth = createAuth(database.db, {
      secret: config.authSecret,
      baseUrl: config.publicUrl,
      trustedOrigins: config.trustedOrigins,
      signupEnabled: config.signupEnabled,
      ...(authEmail ? { email: authEmail } : {}),
      logger: logger.child({ component: "better-auth" }),
    });
    const app = createApp({
      database,
      auth,
      operatorCompanyId: config.operatorCompanyId,
      trustedOrigins: config.trustedOrigins,
      runControl,
      logger,
      accountRunTransport: runTransport,
      audit,
      payloadCommandSecrets: config.cmsCommandSecrets,
      payloadServiceId: config.cmsServiceId,
      openSoulTaskStore,
      openSoulTaskService,
      openSoulSigningSecrets: config.openSoulSigningSecrets,
      openSoulServiceId: config.openSoulServiceId,
      memoryProjectionCommands: new MemoryProjectionOperations(
        database.sql,
        memoryBackend,
      ),
      memory: new RankedCompanyMemory(
        new PostgresCompanyMemory(database.sql),
        memoryBackend,
        logger.child({ component: "memory-recall" }),
      ),
      payloadPublicUrl: config.payloadPublicUrl,
      webhookPublicBaseUrl: config.publicUrl,
      billedToolPolicies: [
        {
          toolId: unifapiPublicDataTool,
          provider: unifapiProvider,
          capability: unifapiPublicDataCapability,
          grantedScope: unifapiPublicDataScope,
          maxEstimatedCostMicros: config.unifapiMaxCallMicros,
        },
      ],
    });
    const reconcileMarketScouting = app.locals.marketScoutingReconcile as
      (() => Promise<void>) | undefined;
    if (reconcileMarketScouting) {
      try {
        await reconcileMarketScouting();
      } catch (error) {
        logger.error(
          {
            eventType: "market_scouting.activation_reconcile_failed",
            err: normalizeError(error),
          },
          "Market scouting startup reconciliation failed",
        );
      }
    }
    const marketScoutingReconcileTimer = setInterval(() => {
      void reconcileMarketScouting?.().catch((error: unknown) => {
        logger.error(
          {
            eventType: "market_scouting.activation_reconcile_failed",
            err: normalizeError(error),
          },
          "Market scouting scheduled reconciliation failed",
        );
      });
    }, 30_000);
    marketScoutingReconcileTimer.unref();
    const server = createServer(app);
    await listenHttpServer(server, config.port, config.host);
    resources = {
      database,
      runTransport,
      server,
      memoryBackend,
      telemetry,
      marketScoutingReconcileTimer,
      ...(authEmail ? { authEmail } : {}),
    };
    logger.info(
      {
        eventType: "server.started",
        host: config.host,
        port: config.port,
        auditRetentionDays: config.auditRetentionDays,
        metricsUrl: telemetry.metricsUrl,
      },
      "Lantern server listening",
    );
  } catch (error) {
    await runCleanupSteps(logger, [
      {
        eventType: "auth.email_shutdown_failed",
        message: "Authentication email shutdown failed after startup error",
        run: async () => {
          await authEmail?.close();
        },
      },
      {
        eventType: "telemetry.shutdown_failed",
        message: "Failed to stop telemetry after server startup error",
        run: () => telemetry.shutdown(),
      },
      {
        eventType: "queue.shutdown_failed",
        message: "Failed to stop queue transport after server startup error",
        run: () => runTransport.stop(),
      },
      {
        eventType: "memory.backend_close_failed",
        message: "Failed to close Mnemon after server startup error",
        run: () => memoryBackend.close(),
      },
      {
        eventType: "database.close_failed",
        message: "Failed to close database after server startup error",
        run: () => database.close(),
      },
    ]);
    throw error;
  }
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(
    { signal, eventType: "server.stopping" },
    "Lantern server shutting down",
  );
  const current = resources;
  if (!current) return;
  const failureCount = await runCleanupSteps(logger, [
    {
      eventType: "market_scouting.reconciler_shutdown_failed",
      message: "Market scouting reconciler shutdown failed",
      run: () => {
        clearInterval(current.marketScoutingReconcileTimer);
        return Promise.resolve();
      },
    },
    {
      eventType: "telemetry.shutdown_failed",
      message: "Telemetry shutdown failed",
      run: () => current.telemetry.shutdown(),
    },
    {
      eventType: "server.close_failed",
      message: "HTTP server shutdown failed",
      run: () => closeHttpServer(current.server),
    },
    {
      eventType: "auth.email_shutdown_failed",
      message: "Authentication email shutdown failed",
      run: async () => {
        await current.authEmail?.close();
      },
    },
    {
      eventType: "queue.shutdown_failed",
      message: "Queue transport shutdown failed",
      run: () => current.runTransport.stop(),
    },
    {
      eventType: "memory.backend_close_failed",
      message: "Server Mnemon backend shutdown failed",
      run: () => current.memoryBackend.close(),
    },
    {
      eventType: "database.close_failed",
      message: "Database shutdown failed",
      run: () => current.database.close(),
    },
  ]);
  if (failureCount > 0) process.exitCode = 1;
  logger.info(
    { signal, eventType: "server.stopped", failureCount },
    "Lantern server stopped",
  );
}

const lifecycle = installProcessLifecycle({
  logger,
  serviceName: "Lantern server",
  shutdown,
});

await main().catch(async (error: unknown) => {
  logger.fatal(
    { err: normalizeError(error), eventType: "server.startup_failed" },
    "Lantern server failed to start",
  );
  process.exitCode = 1;
  await shutdown("startupFailure");
  lifecycle.forceExit();
});

export { createApp } from "./app.js";
export { createAuth, resolveSession } from "./auth.js";
export { loadConfig } from "./config.js";
export { OpenSoulTaskService } from "./opensoul-task-service.js";
export {
  authenticateOpenSoulRequest,
  signOpenSoulRequest,
} from "./opensoul-signature.js";
