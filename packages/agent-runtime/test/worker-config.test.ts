import { describe, expect, it } from "vitest";
import { loadWorkerConfig } from "../src/worker-config.js";

const baseEnvironment = {
  DATABASE_URL: "postgresql://lantern:secret@localhost/lantern",
  LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS: "1000000",
  LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS: "2000000",
  LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS: "3000000",
  LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS: "4000000",
};

describe("loadWorkerConfig", () => {
  it("treats empty optional auth as absent", () => {
    expect(
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_EVE_HTTP_USERNAME: "",
        LANTERN_EVE_HTTP_PASSWORD: "",
      }).eveHttpBasicAuth,
    ).toBeUndefined();
  });
  it("does not send Basic secrets over non-loopback plaintext HTTP", () => {
    const hosts = Object.fromEntries(
      Object.keys(loadWorkerConfig(baseEnvironment).eveAgentHosts).map(
        (role) => [role, "http://example.com"],
      ),
    );
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_EVE_AGENT_HOSTS_JSON: JSON.stringify(hosts),
        LANTERN_EVE_HTTP_USERNAME: "worker",
        LANTERN_EVE_HTTP_PASSWORD: "private",
      }),
    ).toThrow("requires HTTPS");
    const secure = Object.fromEntries(
      Object.keys(hosts).map((role) => [role, "https://example.com"]),
    );
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_EVE_AGENT_HOSTS_JSON: JSON.stringify(secure),
        LANTERN_EVE_HTTP_USERNAME: "worker",
        LANTERN_EVE_HTTP_PASSWORD: "private",
      }),
    ).not.toThrow();
  });
  it("preserves complete Basic credentials and refuses incomplete or unsafe values", () => {
    expect(
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_EVE_HTTP_USERNAME: "worker",
        LANTERN_EVE_HTTP_PASSWORD: " private ",
      }).eveHttpBasicAuth,
    ).toEqual({ username: "worker", password: " private " });
    for (const values of [
      { LANTERN_EVE_HTTP_USERNAME: "worker" },
      { LANTERN_EVE_HTTP_PASSWORD: "private" },
      { LANTERN_EVE_HTTP_USERNAME: "worker", LANTERN_EVE_HTTP_PASSWORD: "" },
      { LANTERN_EVE_HTTP_USERNAME: "worker", LANTERN_EVE_HTTP_PASSWORD: "   " },
      { LANTERN_EVE_HTTP_USERNAME: " ", LANTERN_EVE_HTTP_PASSWORD: "private" },
      {
        LANTERN_EVE_HTTP_USERNAME: "worker:other",
        LANTERN_EVE_HTTP_PASSWORD: "private",
      },
      {
        LANTERN_EVE_HTTP_USERNAME: "worker",
        LANTERN_EVE_HTTP_PASSWORD: "bad\nsecret",
      },
      {
        LANTERN_EVE_HTTP_USERNAME: "worker\u0085",
        LANTERN_EVE_HTTP_PASSWORD: "private",
      },
      {
        LANTERN_EVE_HTTP_USERNAME: "worker",
        LANTERN_EVE_HTTP_PASSWORD: "private\u009f",
      },
    ])
      expect(() =>
        loadWorkerConfig({ ...baseEnvironment, ...values }),
      ).toThrow();
  });
  it("returns typed, bounded defaults", () => {
    expect(loadWorkerConfig(baseEnvironment)).toEqual({
      nodeEnv: "development",
      databaseUrl: baseEnvironment.DATABASE_URL,
      defaultModel: "gpt-6-luna",
      largeModel: "gpt-6.1-sol",
      inputPrice: 1_000_000n,
      outputPrice: 2_000_000n,
      largeInputPrice: 3_000_000n,
      largeOutputPrice: 4_000_000n,
      maxOutputTokens: 4_000,
      eveAgentHosts: {
        director: "http://127.0.0.1:20200",
        researcher: "http://127.0.0.1:20201",
        "growth-analyst": "http://127.0.0.1:20202",
        "aso-release-manager": "http://127.0.0.1:20203",
        "content-strategist": "http://127.0.0.1:20204",
        "creative-producer": "http://127.0.0.1:20205",
        "quality-compliance-editor": "http://127.0.0.1:20206",
        "lifecycle-manager": "http://127.0.0.1:20207",
      },
      logLevel: "info",
      metricsHost: "127.0.0.1",
      metricsPort: 9465,
      telemetryDisabled: false,
      auditRetentionDays: 180,
      healthHost: "127.0.0.1",
      healthPort: 3212,
      externalActionPollMs: 2_000,
      externalActionLeaseMs: 60_000,
      externalActionTimeoutMs: 30_000,
      externalActionMaxAttempts: 5,
      payloadServerUrl: "http://127.0.0.1:3211",
      payloadPublicUrl: "http://127.0.0.1:3211",
      pageSpeedTimeoutMs: 30_000,
      ga4TimeoutMs: 30_000,
      searchConsoleTimeoutMs: 30_000,
      appStoreConnectTimeoutMs: 30_000,
      appTweakTimeoutMs: 30_000,
      appMarketMcpTimeoutMs: 120_000,
      asoConnectTimeoutMs: 120_000,
      googlePlayTimeoutMs: 30_000,
      firepandaTimeoutMs: 15_000,
      googlePlayMcpManifestRevision:
        "mcp-factory-google-play@d26c72c69d22f404665e39bfff0296b30d9463db",
      googlePlayExportTimeoutMs: 30_000,
      dittofeedTimeoutMs: 30_000,
      lifecycleMeasurementTimeoutMs: 30_000,
      codingSandboxPollMs: 5_000,
      codingSandboxLeaseMs: 300_000,
      codingSandboxHeartbeatMs: 10_000,
      artifactS3Region: "us-east-1",
      artifactS3ForcePathStyle: false,
      maxObjectArtifactBytes: 64 * 1_024 * 1_024,
      customerVoiceFeedTimeoutMs: 30_000,
      customerVoiceFeedAllowedHosts: [],
      chatwootTimeoutMs: 30_000,
      chatwootAllowedHosts: [],
      growthBookWriteTimeoutMs: 15_000,
      growthBookWriteAllowedHosts: [],
      mastodonMentionsTimeoutMs: 30_000,
      githubTimeoutMs: 30_000,
      adportTimeoutMs: 30_000,
      memoryProjectorPollMs: 1_000,
      memoryProjectorLeaseMs: 60_000,
      memoryProjectorBatchSize: 25,
      memoryProjectorMaxAttempts: 5,
      schedulerPollMs: 5_000,
      schedulerLeaseMs: 60_000,
      schedulerBatchSize: 25,
    });
  });

  it("parses explicit models, logging, retention, and health settings", () => {
    expect(
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_OPENAI_MODEL: "gpt-small",
        LANTERN_OPENAI_LARGE_MODEL: "gpt-large",
        LANTERN_OPENAI_MAX_OUTPUT_TOKENS: "8000",
        LANTERN_LOG_LEVEL: "debug",
        LANTERN_AUDIT_RETENTION_DAYS: "365",
        LANTERN_WORKER_HEALTH_HOST: "127.0.0.1",
        LANTERN_WORKER_HEALTH_PORT: "4321",
        LANTERN_METRICS_HOST: "0.0.0.0",
        LANTERN_WORKER_METRICS_PORT: "9565",
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://collector:4318/v1/traces",
        OTEL_SDK_DISABLED: "true",
        LANTERN_EXTERNAL_ACTION_POLL_MS: "5000",
        LANTERN_EXTERNAL_ACTION_LEASE_MS: "120000",
        LANTERN_EXTERNAL_ACTION_TIMEOUT_MS: "45000",
        LANTERN_EXTERNAL_ACTION_MAX_ATTEMPTS: "7",
        PAYLOAD_API_KEY: "payload-secret",
        PAYLOAD_SERVER_URL: "http://localhost:4211",
        LANTERN_PAGESPEED_API_KEY: "pagespeed-secret",
        LANTERN_PAGESPEED_TIMEOUT_MS: "15000",
        LANTERN_GA4_TIMEOUT_MS: "20000",
        LANTERN_SEARCH_CONSOLE_TIMEOUT_MS: "25000",
        LANTERN_APP_STORE_CONNECT_TIMEOUT_MS: "27000",
        LANTERN_APPTWEAK_TIMEOUT_MS: "28000",
        LANTERN_APP_MARKET_MCP_COMMAND: "/opt/lantern/app-market-mcp",
        LANTERN_APP_MARKET_MCP_TIMEOUT_MS: "28500",
        LANTERN_ASO_CONNECT_COMMAND: "/opt/lantern/run-aso-connect",
        LANTERN_ASO_CONNECT_NODE_COMMAND: "/opt/lantern/node24",
        LANTERN_ASO_CONNECT_TIMEOUT_MS: "28750",
        LANTERN_GOOGLE_PLAY_TIMEOUT_MS: "29000",
        LANTERN_GOOGLE_PLAY_MCP_COMMAND: "/opt/lantern/google-play-mcp",
        LANTERN_GOOGLE_PLAY_MCP_CONFIG_PATH: "/etc/lantern/google-play.toml",
        LANTERN_GOOGLE_PLAY_MCP_MANIFEST_REVISION: "reviewed-revision",
        LANTERN_GOOGLE_PLAY_EXPORT_TIMEOUT_MS: "31000",
        LANTERN_LIFECYCLE_MEASUREMENT_TIMEOUT_MS: "31500",
        LANTERN_ARTIFACT_S3_URI: "s3://lantern-artifacts/prod",
        LANTERN_ARTIFACT_S3_ENDPOINT: "https://objects.internal",
        LANTERN_ARTIFACT_S3_REGION: "eu-west-1",
        LANTERN_ARTIFACT_S3_FORCE_PATH_STYLE: "true",
        LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION: "aws:kms",
        LANTERN_ARTIFACT_S3_KMS_KEY_ID: "alias/lantern-artifacts",
        LANTERN_MAX_OBJECT_ARTIFACT_BYTES: "33554432",
        LANTERN_CUSTOMER_VOICE_FEED_TIMEOUT_MS: "32000",
        LANTERN_CUSTOMER_VOICE_FEED_ALLOWED_HOSTS:
          "feedback.example.com, SUPPORT.EXAMPLE.COM.",
        LANTERN_CHATWOOT_TIMEOUT_MS: "33000",
        LANTERN_CHATWOOT_ALLOWED_HOSTS: "app.chatwoot.com, SUPPORT.INTERNAL.",
        LANTERN_GITHUB_TIMEOUT_MS: "34000",
        LANTERN_ADPORT_TIMEOUT_MS: "35000",
        LANTERN_SCHEDULER_POLL_MS: "7500",
        LANTERN_SCHEDULER_LEASE_MS: "90000",
        LANTERN_SCHEDULER_BATCH_SIZE: "40",
      }),
    ).toMatchObject({
      defaultModel: "gpt-small",
      largeModel: "gpt-large",
      maxOutputTokens: 8_000,
      logLevel: "debug",
      auditRetentionDays: 365,
      healthHost: "127.0.0.1",
      healthPort: 4321,
      metricsHost: "0.0.0.0",
      metricsPort: 9565,
      otlpTraceEndpoint: "http://collector:4318/v1/traces",
      telemetryDisabled: true,
      externalActionPollMs: 5_000,
      externalActionLeaseMs: 120_000,
      externalActionTimeoutMs: 45_000,
      externalActionMaxAttempts: 7,
      payloadApiKey: "payload-secret",
      payloadServerUrl: "http://localhost:4211",
      pageSpeedApiKey: "pagespeed-secret",
      pageSpeedTimeoutMs: 15_000,
      ga4TimeoutMs: 20_000,
      searchConsoleTimeoutMs: 25_000,
      appStoreConnectTimeoutMs: 27_000,
      appTweakTimeoutMs: 28_000,
      appMarketMcpCommand: "/opt/lantern/app-market-mcp",
      appMarketMcpTimeoutMs: 28_500,
      asoConnectCommand: "/opt/lantern/run-aso-connect",
      asoConnectNodeCommand: "/opt/lantern/node24",
      asoConnectTimeoutMs: 28_750,
      googlePlayTimeoutMs: 29_000,
      googlePlayMcpCommand: "/opt/lantern/google-play-mcp",
      googlePlayMcpConfigPath: "/etc/lantern/google-play.toml",
      googlePlayMcpManifestRevision: "reviewed-revision",
      googlePlayExportTimeoutMs: 31_000,
      dittofeedTimeoutMs: 30_000,
      lifecycleMeasurementTimeoutMs: 31_500,
      artifactS3Uri: "s3://lantern-artifacts/prod",
      artifactS3Endpoint: "https://objects.internal",
      artifactS3Region: "eu-west-1",
      artifactS3ForcePathStyle: true,
      artifactS3ServerSideEncryption: "aws:kms",
      artifactS3KmsKeyId: "alias/lantern-artifacts",
      maxObjectArtifactBytes: 32 * 1_024 * 1_024,
      customerVoiceFeedTimeoutMs: 32_000,
      customerVoiceFeedAllowedHosts: [
        "feedback.example.com",
        "support.example.com",
      ],
      chatwootTimeoutMs: 33_000,
      chatwootAllowedHosts: ["app.chatwoot.com", "support.internal"],
      growthBookWriteTimeoutMs: 15_000,
      growthBookWriteAllowedHosts: [],
      githubTimeoutMs: 34_000,
      adportTimeoutMs: 35_000,
      schedulerPollMs: 7_500,
      schedulerLeaseMs: 90_000,
      schedulerBatchSize: 40,
    });
  });

  it("parses Daytona settings without carrying the API key", () => {
    const config = loadWorkerConfig({
      ...baseEnvironment,
      LANTERN_DAYTONA_API_KEY: "dtn_secretsecretsecretsecret",
      LANTERN_DAYTONA_API_URL: "https://app.daytona.io/api",
      LANTERN_DAYTONA_TARGET: "eu",
      LANTERN_DAYTONA_SNAPSHOT: "lantern-coding",
      LANTERN_CODING_SANDBOX_LEASE_MS: "600000",
    });
    expect(config).toMatchObject({
      daytonaApiUrl: "https://app.daytona.io/api",
      daytonaTarget: "eu",
      daytonaSnapshot: "lantern-coding",
      codingSandboxLeaseMs: 600_000,
    });
    expect(Object.values(config).map(String).join(" ")).not.toContain(
      "dtn_secret",
    );
    // The lease must outlive the provider's delete wait.
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_CODING_SANDBOX_LEASE_MS: "60000",
      }),
    ).toThrow();
  });

  it("rejects missing prices and unsafe numeric bounds", () => {
    const missingPrice = { ...baseEnvironment };
    delete (missingPrice as Partial<typeof baseEnvironment>)
      .LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS;
    expect(() => loadWorkerConfig(missingPrice)).toThrow();
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_OPENAI_MAX_OUTPUT_TOKENS: "100001",
      }),
    ).toThrow();
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_WORKER_HEALTH_PORT: "70000",
      }),
    ).toThrow();
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS: "0",
      }),
    ).toThrow();
  });

  it("accepts an exact role host map and rejects missing, unknown, or unsafe hosts", () => {
    const hosts = Object.fromEntries(
      [
        "director",
        "researcher",
        "growth-analyst",
        "aso-release-manager",
        "content-strategist",
        "creative-producer",
        "quality-compliance-editor",
        "lifecycle-manager",
      ].map((role, index) => [
        role,
        `https://${role}.internal:${String(20200 + index)}`,
      ]),
    );
    expect(
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_EVE_AGENT_HOSTS_JSON: JSON.stringify(hosts),
      }).eveAgentHosts,
    ).toEqual(hosts);
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_EVE_AGENT_HOSTS_JSON: JSON.stringify({
          director: "http://localhost:20200",
        }),
      }),
    ).toThrow(/Missing Eve marketing role host/);
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_EVE_AGENT_HOSTS_JSON: JSON.stringify({
          ...hosts,
          intruder: "https://intruder.internal",
        }),
      }),
    ).toThrow(/Unknown Eve marketing role host/);
    expect(() =>
      loadWorkerConfig({
        ...baseEnvironment,
        LANTERN_EVE_AGENT_HOSTS_JSON: JSON.stringify({
          ...hosts,
          director: "https://user:secret@director.internal",
        }),
      }),
    ).toThrow(/Invalid Eve marketing role host URL/);
  });
});
it("accepts only absolute Firepanda and Lightpanda executables", () => {
  expect(
    loadWorkerConfig({
      ...baseEnvironment,
      LANTERN_FIREPANDA_COMMAND: "/usr/local/bin/firepanda",
      LANTERN_FIREPANDA_LIGHTPANDA: "/usr/local/bin/lightpanda",
    }),
  ).toMatchObject({
    firepandaCommand: "/usr/local/bin/firepanda",
    firepandaLightpandaCommand: "/usr/local/bin/lightpanda",
    firepandaTimeoutMs: 15_000,
  });
  for (const field of [
    "LANTERN_FIREPANDA_COMMAND",
    "LANTERN_FIREPANDA_LIGHTPANDA",
  ]) {
    expect(() =>
      loadWorkerConfig({ ...baseEnvironment, [field]: "firepanda" }),
    ).toThrow("absolute executable path");
  }
});
