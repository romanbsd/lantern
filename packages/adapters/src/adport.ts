import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import {
  adportUpstreamVersion,
  type PaidMediaUpstreamProvider,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";

// Exact tool names this adapter may invoke. adport also registers create/
// update/activate/budget/pause/archive tools; none are reachable from here,
// and there is deliberately no generic passthrough.
const READ_ONLY_TOOLS = new Set(["accounts_list", "report"]);
const CAMPAIGN_PREVIEW_TOOLS = {
  google: "google_create_campaign",
  apple: "apple_create_campaign",
  microsoft: "microsoft_create_campaign",
} as const;
const CampaignShellSchemas = {
  google: z
    .object({
      account_id: z.string().min(1),
      name: z.string().min(1),
      daily_budget_micros: z.number().int().positive(),
      channel_type: z.literal("SEARCH"),
      status: z.literal("PAUSED"),
    })
    .strict(),
  apple: z
    .object({
      account_id: z.string().min(1),
      name: z.string().min(1),
      adam_id: z.number().int().positive(),
      countries_or_regions: z.array(z.string().min(2)).min(1),
      daily_budget: z.number().int().positive(),
      currency: z.string().length(3),
      status: z.literal("PAUSED"),
    })
    .strict(),
  microsoft: z
    .object({
      account_id: z.string().min(1),
      name: z.string().min(1),
      daily_budget: z.number().int().positive(),
      time_zone: z.string().min(1),
      status: z.literal("Paused"),
    })
    .strict(),
};
const REPORT_METRICS = [
  "spend",
  "impressions",
  "clicks",
  "conversions",
  "conversion_value",
] as const;

export type AdportErrorKind =
  | "configuration"
  | "write_blocked"
  | "version_mismatch"
  | "not_connected"
  | "authentication"
  | "forbidden"
  | "rate_limited"
  | "timeout"
  | "malformed_response"
  | "response_too_large"
  | "provider_outage"
  | "invalid_request";

const RETRYABLE: ReadonlySet<AdportErrorKind> = new Set([
  "rate_limited",
  "timeout",
  "provider_outage",
]);

export class AdportError extends Error {
  override readonly name = "AdportError";
  readonly retryable: boolean;
  constructor(
    message: string,
    readonly kind: AdportErrorKind,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.retryable = RETRYABLE.has(kind);
  }
}

export function assertReadOnlyAdportTool(tool: string): void {
  if (!READ_ONLY_TOOLS.has(tool))
    throw new AdportError(
      `adport tool is not an allowlisted read: ${tool}`,
      "write_blocked",
    );
}

const ProviderMessageSchema = z.object({
  provider: z.string(),
  message: z.string(),
});

const AccountsOutputSchema = z.object({
  accounts: z.array(
    z.object({
      provider: z.string(),
      id: z.string(),
      name: z.string(),
      currency: z.string().optional(),
      status: z.string().optional(),
    }),
  ),
  errors: z.array(ProviderMessageSchema),
});

const MetricValueSchema = z.number().nullable().optional();
const ReportOutputSchema = z.object({
  rows: z.array(
    z.object({
      provider: z.string(),
      accountId: z.string(),
      currency: z.string().optional(),
      entity: z.object({
        level: z.string(),
        id: z.string(),
        name: z.string(),
        status: z.string().optional(),
      }),
      metrics: z.object(
        Object.fromEntries(
          REPORT_METRICS.map((metric) => [metric, MetricValueSchema]),
        ) as Record<(typeof REPORT_METRICS)[number], typeof MetricValueSchema>,
      ),
    }),
  ),
  truncated: z.boolean(),
  errors: z.array(ProviderMessageSchema),
  warnings: z.array(ProviderMessageSchema),
});
export type AdportReportOutput = z.infer<typeof ReportOutputSchema>;

export type AdportAccount = {
  provider: string;
  id: string;
  name: string;
  currency: string | null;
};

// All values are exact decimal strings; null means the provider did not
// report the metric (no data), which is never the same as zero.
export type AdportCampaignDay = {
  accountId: string;
  currency: string | null;
  campaignId: string;
  campaignName: string;
  spendMicros: string | null;
  impressions: string | null;
  clicks: string | null;
  conversions: string | null;
  conversionValueMicros: string | null;
};

export type AdportDayReport = {
  rows: readonly AdportCampaignDay[];
  truncated: boolean;
  errors: readonly { provider: string; message: string }[];
  warnings: readonly { provider: string; message: string }[];
  // Validated provider payload, retained verbatim as raw evidence.
  raw: AdportReportOutput;
};

const CampaignPreviewOutputSchema = z.object({
  status: z.literal("pending_validation"),
  applied: z.literal(false),
  pending_operation_id: z.string().min(1),
  preview: z.object({
    summary: z.string(),
    changes: z.array(z.string()),
    coercions: z.array(z.string()),
    budgetDeltas: z.array(
      z.object({
        target: z.string(),
        currency: z.string().optional(),
        fromMicros: z.number().optional(),
        toMicros: z.number(),
      }),
    ),
    serverValidated: z.boolean(),
  }),
});

export type AdportCampaignPreview = {
  summary: string;
  changes: readonly string[];
  coercions: readonly string[];
  budgetDeltas: readonly {
    target: string;
    currency?: string;
    fromMicros?: number;
    toMicros: number;
  }[];
  serverValidated: boolean;
};

export type AdportClientOptions = {
  executable: string;
  allowedExecutables: readonly string[];
  provider: PaidMediaUpstreamProvider;
  // The adport credentials.json document from the connection secretRef.
  credentialsJson: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  logger?: LanternLogger;
};

export class AdportClient {
  private versionChecked = false;
  private readonly secrets: readonly string[];

  constructor(private readonly options: AdportClientOptions) {
    if (
      !isAbsolute(options.executable) ||
      !options.allowedExecutables.includes(options.executable)
    )
      throw new AdportError(
        "adport executable is not in the exact allowlist",
        "configuration",
      );
    this.secrets = secretStrings(options.credentialsJson);
  }

  async listAccounts(): Promise<readonly AdportAccount[]> {
    const output = AccountsOutputSchema.safeParse(
      await this.callTool("accounts_list", {
        provider: this.options.provider,
      }),
    );
    if (!output.success)
      throw new AdportError(
        "adport accounts_list response failed schema validation",
        "malformed_response",
      );
    if (output.data.errors.length > 0)
      throw new AdportError(
        "adport accounts_list reported provider errors",
        "provider_outage",
      );
    return output.data.accounts.map((account) => ({
      provider: account.provider,
      id: account.id,
      name: inertText(account.name),
      currency: account.currency ?? null,
    }));
  }

  /**
   * adport 0.6.1's first guarded-write step validates only. Its pending ID
   * remains inside the disposable home and is never returned to callers.
   * The second/apply step is intentionally unreachable from this adapter.
   */
  async previewPausedCampaignShell(
    input: Record<string, unknown>,
  ): Promise<AdportCampaignPreview> {
    const tool = CAMPAIGN_PREVIEW_TOOLS[this.options.provider];
    if (!CampaignShellSchemas[this.options.provider].safeParse(input).success)
      throw new AdportError(
        "Unsafe adport campaign preview input",
        "invalid_request",
      );
    // A caller cannot smuggle pending_operation_id into the command.
    const parsed = CampaignPreviewOutputSchema.safeParse(
      await this.callTool(tool, input, "preview"),
    );
    if (!parsed.success)
      throw new AdportError(
        "adport campaign preview was not validation-only",
        "malformed_response",
      );
    const preview = parsed.data.preview;
    if (
      preview.budgetDeltas.some(
        (delta) =>
          !Number.isSafeInteger(delta.toMicros) ||
          (delta.fromMicros !== undefined &&
            !Number.isSafeInteger(delta.fromMicros)),
      )
    )
      throw new AdportError(
        "adport preview budget was not an exact integer",
        "malformed_response",
      );
    return {
      summary: this.redact(preview.summary),
      changes: preview.changes.map((item) => this.redact(item)),
      coercions: preview.coercions.map((item) => this.redact(item)),
      budgetDeltas: preview.budgetDeltas.map((delta) => ({
        target: this.redact(delta.target, 256),
        ...(delta.currency
          ? { currency: this.redact(delta.currency, 256) }
          : {}),
        ...(delta.fromMicros === undefined
          ? {}
          : { fromMicros: delta.fromMicros }),
        toMicros: delta.toMicros,
      })),
      serverValidated: preview.serverValidated,
    };
  }

  /** One calendar day, interpreted by the provider in the account timezone. */
  async reportDay(request: {
    accountId: string;
    date: string;
    rowLimit: number;
  }): Promise<AdportDayReport> {
    const output = ReportOutputSchema.safeParse(
      await this.callTool("report", {
        provider: this.options.provider,
        account_ids: [request.accountId],
        level: "campaign",
        metrics: [...REPORT_METRICS],
        date_range: { start: request.date, end: request.date },
        limit: request.rowLimit,
      }),
    );
    if (!output.success)
      throw new AdportError(
        "adport report response failed schema validation",
        "malformed_response",
      );
    const raw = output.data;
    return {
      rows: raw.rows.map((row) => ({
        accountId: row.accountId,
        currency: row.currency ?? null,
        campaignId: row.entity.id,
        campaignName: inertText(row.entity.name),
        spendMicros: micros(row.metrics.spend),
        impressions: count(row.metrics.impressions),
        clicks: count(row.metrics.clicks),
        conversions: decimal(row.metrics.conversions),
        conversionValueMicros: micros(row.metrics.conversion_value),
      })),
      truncated: raw.truncated,
      errors: raw.errors.map((item) => this.redactMessage(item)),
      warnings: raw.warnings.map((item) => this.redactMessage(item)),
      raw,
    };
  }

  private redactMessage(item: { provider: string; message: string }) {
    return { provider: item.provider, message: this.redact(item.message) };
  }

  private async callTool(
    tool: string,
    input: object,
    mode: "read" | "preview" = "read",
  ): Promise<unknown> {
    if (mode === "read") assertReadOnlyAdportTool(tool);
    else if (tool !== CAMPAIGN_PREVIEW_TOOLS[this.options.provider])
      throw new AdportError("Unexpected adport preview tool", "write_blocked");
    const home = await mkdtemp(join(tmpdir(), "lantern-adport-"));
    try {
      await writeFile(
        join(home, "credentials.json"),
        scopedCredentials(this.options.credentialsJson, this.options.provider),
        { mode: 0o600 },
      );
      if (!this.versionChecked) {
        const version = (await this.run(home, ["--version"], "version")).trim();
        if (version !== adportUpstreamVersion)
          throw new AdportError(
            `adport ${version.slice(0, 40)} is not the pinned ${adportUpstreamVersion}`,
            "version_mismatch",
          );
        this.versionChecked = true;
      }
      const stdout = await this.run(
        home,
        ["tools", "run", tool, "--input", JSON.stringify(input)],
        tool,
        mode,
      );
      try {
        return JSON.parse(stdout) as unknown;
      } catch (error) {
        throw new AdportError(
          `adport ${tool} returned invalid JSON`,
          "malformed_response",
          { cause: error },
        );
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }

  private run(
    home: string,
    args: string[],
    tool: string,
    mode: "read" | "preview" = "read",
  ): Promise<string> {
    const logger = this.options.logger;
    const timeoutMs = this.options.timeoutMs ?? 60_000;
    const maxOutputBytes = this.options.maxOutputBytes ?? 4_000_000;
    const startedAt = Date.now();
    logger?.info(
      {
        eventType: "adapter.adport.started",
        tool,
        mode,
        provider: this.options.provider,
      },
      `adport ${mode} started`,
    );
    return new Promise((resolve, reject) => {
      // Minimal environment: no inherited provider env vars (the google
      // module would otherwise read GOOGLE_ADS_*), no ADPORT_POLICY/DEMO.
      const child = spawn(this.options.executable, args, {
        shell: false,
        cwd: home,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: home,
          ADPORT_HOME: home,
          NO_COLOR: "1",
        },
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let bytes = 0;
      let finished = false;
      const settle = (error: AdportError | null, output = "") => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (!error) {
          logger?.info(
            {
              eventType: "adapter.adport.completed",
              tool,
              mode,
              provider: this.options.provider,
              durationMs: Date.now() - startedAt,
            },
            `adport ${mode} completed`,
          );
          resolve(output);
          return;
        }
        child.kill("SIGKILL");
        logger?.error(
          {
            eventType: "adapter.adport.failed",
            tool,
            mode,
            provider: this.options.provider,
            kind: error.kind,
            message: error.message,
            durationMs: Date.now() - startedAt,
          },
          `adport ${mode} failed`,
        );
        reject(error);
      };
      const timer = setTimeout(() => {
        settle(
          new AdportError(
            `adport ${tool} timed out after ${String(timeoutMs)}ms`,
            "timeout",
          ),
        );
      }, timeoutMs);
      const collect = (target: Buffer[]) => (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxOutputBytes) {
          settle(
            new AdportError(
              `adport ${tool} output exceeded ${String(maxOutputBytes)} bytes`,
              "response_too_large",
            ),
          );
          return;
        }
        target.push(chunk);
      };
      child.stdout.on("data", collect(stdout));
      child.stderr.on("data", collect(stderr));
      child.once("error", (error) => {
        settle(
          new AdportError(
            `adport could not start: ${error.message}`,
            "configuration",
          ),
        );
      });
      child.once("close", (exitCode) => {
        if (exitCode === 0) {
          settle(null, Buffer.concat(stdout).toString("utf8"));
          return;
        }
        settle(
          classifyFailure(
            this.redact(Buffer.concat(stderr).toString("utf8")),
            tool,
          ),
        );
      });
    });
  }

  private redact(text: string, maxLength = 2_000): string {
    let redacted = text;
    for (const secret of this.secrets)
      redacted = redacted.replaceAll(secret, "[REDACTED]");
    return inertText(redacted, maxLength);
  }
}

/**
 * adport prints `{error, message, details}` to stderr for its own errors;
 * provider HTTP status is only available inside the message text.
 */
export function classifyFailure(stderr: string, tool: string): AdportError {
  let code: string | null = null;
  let message = stderr;
  try {
    const parsed = z
      .object({ error: z.string(), message: z.string() })
      .safeParse(JSON.parse(stderr));
    if (parsed.success) {
      code = parsed.data.error;
      message = parsed.data.message;
    }
  } catch {
    // Not adport's JSON envelope (e.g. an uncaught network error stack).
  }
  const summary = `adport ${tool} failed: ${message.slice(0, 500)}`;
  if (code === "NOT_CONNECTED")
    return new AdportError(summary, "not_connected");
  if (code === "INVALID_INPUT" || code === "UNKNOWN_TOOL")
    return new AdportError(summary, "invalid_request");
  if (code === "POLICY_VIOLATION" || code?.startsWith("PENDING_"))
    return new AdportError(summary, "write_blocked");
  const status = Number(/HTTP (\d{3})/.exec(message)?.[1] ?? 0);
  if (status === 401) return new AdportError(summary, "authentication");
  if (status === 403) return new AdportError(summary, "forbidden");
  if (status === 429) return new AdportError(summary, "rate_limited");
  if (status >= 400 && status < 500)
    return new AdportError(summary, "invalid_request");
  return new AdportError(summary, "provider_outage");
}

function scopedCredentials(
  credentialsJson: string,
  provider: PaidMediaUpstreamProvider,
): string {
  const parsed = z
    .object({
      version: z.literal(1),
      credentials: z.record(z.string(), z.unknown()),
    })
    .safeParse(safeJson(credentialsJson));
  const entry = parsed.success ? parsed.data.credentials[provider] : undefined;
  if (!entry)
    throw new AdportError(
      `adport credentials contain no ${provider} entry`,
      "not_connected",
    );
  // Only the bound provider's credential is materialized for the process.
  return JSON.stringify({ version: 1, credentials: { [provider]: entry } });
}

function secretStrings(credentialsJson: string): string[] {
  const found: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string" && value.length >= 7) found.push(value);
    else if (value && typeof value === "object")
      for (const item of Object.values(value)) walk(item);
  };
  walk(safeJson(credentialsJson));
  return found.sort((left, right) => right.length - left.length);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Untrusted provider text: control characters stripped, length bounded. */
export function inertText(text: string, maxLength = 256): string {
  let printable = "";
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (
      code === 9 ||
      code === 10 ||
      code === 13 ||
      (code >= 32 && code !== 127)
    )
      printable += character;
  }
  return printable.slice(0, maxLength);
}

function decimal(value: number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,6}))?$/.exec(text);
  if (!Number.isFinite(value) || !match)
    throw new AdportError(
      `adport metric ${text} is not a non-negative decimal with at most 6 places`,
      "malformed_response",
    );
  return text;
}

function count(value: number | null | undefined): string | null {
  const text = decimal(value);
  if (text !== null && !Number.isSafeInteger(Number(text)))
    throw new AdportError(
      `adport count ${text} is not an integer`,
      "malformed_response",
    );
  return text;
}

/** Exact account-currency decimal to integer micros. */
export function micros(value: number | null | undefined): string | null {
  const text = decimal(value);
  if (text === null) return null;
  const [whole = "0", fraction = ""] = text.split(".");
  return (
    BigInt(whole) * 1_000_000n +
    BigInt(fraction.padEnd(6, "0"))
  ).toString();
}
