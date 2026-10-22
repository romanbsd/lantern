import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const baseEnvironment = {
  DATABASE_URL: "postgresql://lantern:secret@localhost/lantern",
  BETTER_AUTH_SECRET: "a-secure-development-secret-32-chars",
  LANTERN_CMS_COMMAND_SECRET: "a-secure-cms-command-secret-32-chars",
  LANTERN_OPENSOUL_SIGNING_SECRET: "a-secure-opensoul-signing-secret-32-chars",
  LANTERN_PUBLIC_URL: "http://localhost:8080/path-is-ignored",
};

describe("loadConfig", () => {
  it("requires complete mail configuration before opening public registration", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, LANTERN_SIGNUP_ENABLED: "true" }),
    ).toThrow();
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        LANTERN_AUTH_SMTP_URL: "smtps://mail.example.test",
      }),
    ).toThrow();
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        LANTERN_AUTH_EMAIL_FROM: "auth@example.test",
      }),
    ).toThrow();
    expect(
      loadConfig({
        ...baseEnvironment,
        LANTERN_SIGNUP_ENABLED: "true",
        LANTERN_AUTH_SMTP_URL: "smtps://mail.example.test",
        LANTERN_AUTH_EMAIL_FROM: "auth@example.test",
      }),
    ).toMatchObject({
      signupEnabled: true,
      authEmail: {
        smtpUrl: "smtps://mail.example.test",
        from: "auth@example.test",
      },
    });
    expect(
      loadConfig({
        ...baseEnvironment,
        LANTERN_AUTH_SMTP_URL: "",
        LANTERN_AUTH_EMAIL_FROM: "",
      }).signupEnabled,
    ).toBe(false);
  });
  it("applies safe development defaults and derives the trusted origin", () => {
    expect(loadConfig(baseEnvironment)).toEqual({
      nodeEnv: "development",
      databaseUrl: baseEnvironment.DATABASE_URL,
      authSecret: baseEnvironment.BETTER_AUTH_SECRET,
      publicUrl: baseEnvironment.LANTERN_PUBLIC_URL,
      port: 3210,
      host: "127.0.0.1",
      signupEnabled: false,
      trustedOrigins: ["http://localhost:8080"],
      logLevel: "info",
      metricsHost: "127.0.0.1",
      metricsPort: 9464,
      telemetryDisabled: false,
      auditRetentionDays: 180,
      unifapiMaxCallMicros: "1000000",
      cmsCommandSecrets: [baseEnvironment.LANTERN_CMS_COMMAND_SECRET],
      cmsServiceId: "payload-cms",
      openSoulSigningSecrets: [baseEnvironment.LANTERN_OPENSOUL_SIGNING_SECRET],
      openSoulServiceId: "opensoul",
      payloadPublicUrl: "http://127.0.0.1:3211",
      operatorCompanyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });
  });

  it("accepts a bounded previous service credential during rotation", () => {
    expect(
      loadConfig({
        ...baseEnvironment,
        LANTERN_CMS_COMMAND_PREVIOUS_SECRET:
          "previous-cms-command-secret-32-characters",
        LANTERN_CMS_SERVICE_ID: "payload-cms-blue",
        LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET:
          "previous-opensoul-secret-at-least-32-characters",
        LANTERN_OPENSOUL_SERVICE_ID: "opensoul-blue",
      }),
    ).toMatchObject({
      cmsCommandSecrets: [
        baseEnvironment.LANTERN_CMS_COMMAND_SECRET,
        "previous-cms-command-secret-32-characters",
      ],
      cmsServiceId: "payload-cms-blue",
      openSoulSigningSecrets: [
        baseEnvironment.LANTERN_OPENSOUL_SIGNING_SECRET,
        "previous-opensoul-secret-at-least-32-characters",
      ],
      openSoulServiceId: "opensoul-blue",
    });
  });

  it("treats blank previous service credentials as not configured", () => {
    expect(
      loadConfig({
        ...baseEnvironment,
        LANTERN_CMS_COMMAND_PREVIOUS_SECRET: "",
        LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET: "",
      }),
    ).toMatchObject({
      cmsCommandSecrets: [baseEnvironment.LANTERN_CMS_COMMAND_SECRET],
      openSoulSigningSecrets: [baseEnvironment.LANTERN_OPENSOUL_SIGNING_SECRET],
    });
  });

  it("parses explicit runtime values", () => {
    const config = loadConfig({
      ...baseEnvironment,
      NODE_ENV: "test",
      LANTERN_PORT: "4321",
      LANTERN_HOST: "0.0.0.0",
      LANTERN_SIGNUP_ENABLED: "true",
      LANTERN_AUTH_SMTP_URL: "smtps://mail.example.test",
      LANTERN_AUTH_EMAIL_FROM: "auth@example.test",
      LANTERN_OPERATOR_COMPANY_ID: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      LANTERN_METRICS_HOST: "0.0.0.0",
      LANTERN_METRICS_PORT: "9564",
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://collector:4318/v1/traces",
      OTEL_SDK_DISABLED: "true",
    });
    expect(config).toMatchObject({
      nodeEnv: "test",
      port: 4321,
      host: "0.0.0.0",
      signupEnabled: true,
      operatorCompanyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      metricsHost: "0.0.0.0",
      metricsPort: 9564,
      otlpTraceEndpoint: "http://collector:4318/v1/traces",
      telemetryDisabled: true,
    });
  });

  it("requires HTTPS in production", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, NODE_ENV: "production" }),
    ).toThrow(/HTTPS/);
    expect(
      loadConfig({
        ...baseEnvironment,
        NODE_ENV: "production",
        LANTERN_PUBLIC_URL: "https://lantern.example.com",
      }).trustedOrigins,
    ).toEqual(["https://lantern.example.com"]);
  });

  it("rejects weak secrets and invalid ports", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, BETTER_AUTH_SECRET: "short" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...baseEnvironment, LANTERN_PORT: "70000" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...baseEnvironment, LANTERN_CMS_COMMAND_SECRET: "short" }),
    ).toThrow();
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        LANTERN_OPENSOUL_SIGNING_SECRET: "short",
      }),
    ).toThrow();
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        LANTERN_UNIFAPI_MAX_CALL_MICROS: "0",
      }),
    ).toThrow();
  });

  it("validates logging severity and audit retention", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, LANTERN_LOG_LEVEL: "verbose" }),
    ).toThrow();
    expect(() =>
      loadConfig({ ...baseEnvironment, LANTERN_AUDIT_RETENTION_DAYS: "0" }),
    ).toThrow();
    expect(
      loadConfig({
        ...baseEnvironment,
        LANTERN_LOG_LEVEL: "debug",
        LANTERN_AUDIT_RETENTION_DAYS: "365",
      }),
    ).toMatchObject({ logLevel: "debug", auditRetentionDays: 365 });
  });

  it("merges additional trusted origins and de-duplicates them", () => {
    const config = loadConfig({
      ...baseEnvironment,
      LANTERN_TRUSTED_ORIGINS:
        "http://localhost:5173, https://admin.example.com, http://localhost:5173",
    });
    expect(config.trustedOrigins).toEqual([
      "http://localhost:8080",
      "http://localhost:5173",
      "https://admin.example.com",
    ]);
  });

  it("requires HTTPS for every trusted origin in production", () => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        NODE_ENV: "production",
        LANTERN_PUBLIC_URL: "https://lantern.example.com",
        LANTERN_TRUSTED_ORIGINS: "http://localhost:5173",
      }),
    ).toThrow(/HTTPS/);
    expect(
      loadConfig({
        ...baseEnvironment,
        NODE_ENV: "production",
        LANTERN_PUBLIC_URL: "https://lantern.example.com",
        LANTERN_TRUSTED_ORIGINS: "https://admin.example.com",
      }).trustedOrigins,
    ).toEqual(["https://lantern.example.com", "https://admin.example.com"]);
  });

  it("rejects invalid trusted origin URLs", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, LANTERN_TRUSTED_ORIGINS: "not-a-url" }),
    ).toThrow(/http\(s\) URLs/);
  });
});
