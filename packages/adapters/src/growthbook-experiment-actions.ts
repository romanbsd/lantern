import { createHash } from "node:crypto";
import { canonicalize } from "json-canonicalize";
import type { LanternLogger } from "@lantern/observability";
import { assignmentDigest } from "@lantern/core";
import { z } from "zod";
import {
  GROWTHBOOK_EXPERIMENT_UPSTREAM,
  GROWTHBOOK_MAX_HISTORICAL_PHASES,
  GROWTHBOOK_MAX_ROLLBACK_REVISIONS,
  GrowthBookFeatureExperimentSnapshotSchema,
  type GrowthBookFeatureExperimentSnapshot,
} from "@lantern/contracts";

export const GROWTHBOOK_WRITE_MAX_BODY_BYTES = 256 * 1_024;
export const GROWTHBOOK_UPSTREAM_COMMIT = GROWTHBOOK_EXPERIMENT_UPSTREAM.commit;

const CredentialSchema = z
  .object({
    apiKey: z.string().trim().min(8).max(500),
    baseUrl: z.url().refine((value) => {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.search === "" &&
        url.hash === ""
      );
    }, "baseUrl must be a credential-free HTTPS URL"),
  })
  .strict();

export type GrowthBookWriteCredential = z.infer<typeof CredentialSchema>;

export class GrowthBookExperimentActionError extends Error {
  override readonly name = "GrowthBookExperimentActionError";

  constructor(
    message: string,
    readonly code:
      | "authorization"
      | "not_found"
      | "conflict"
      | "rate_limit"
      | "malformed"
      | "outage"
      | "host_rejected"
      | "verification_failed"
      | "unsupported",
    readonly phase: "before_dispatch" | "after_dispatch",
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function parseGrowthBookWriteCredential(
  raw: string,
): GrowthBookWriteCredential {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook write credential is not valid JSON",
      "authorization",
      "before_dispatch",
      { cause: error },
    );
  }
  const parsed = CredentialSchema.safeParse(value);
  if (!parsed.success) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook write credential is invalid",
      "authorization",
      "before_dispatch",
    );
  }
  return parsed.data;
}

type FetchLike = typeof fetch;

export class GrowthBookExperimentActions {
  constructor(
    private readonly credential: GrowthBookWriteCredential,
    private readonly allowedHosts: readonly string[],
    private readonly timeoutMs: number,
    private readonly fetchImplementation: FetchLike = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async readExperiment(
    experimentId: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      "GET",
      `/api/v1/experiments/${encodeURIComponent(experimentId)}`,
      undefined,
      signal,
    );
  }

  async readFeature(featureId: string, signal?: AbortSignal): Promise<unknown> {
    return this.request(
      "GET",
      `/api/v2/features/${encodeURIComponent(featureId)}`,
      undefined,
      signal,
    );
  }

  async listFeatureRevisions(
    featureId: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      "GET",
      `/api/v2/features/${encodeURIComponent(featureId)}/revisions?limit=${String(GROWTHBOOK_MAX_ROLLBACK_REVISIONS)}`,
      undefined,
      signal,
    );
  }

  async readFeatureRevision(
    featureId: string,
    version: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      "GET",
      `/api/v2/features/${encodeURIComponent(featureId)}/revisions/${String(version)}`,
      undefined,
      signal,
    );
  }

  async createExperiment(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request("POST", "/api/v1/experiments", body, signal);
  }

  async createFeature(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request("POST", "/api/v2/features", body, signal);
  }

  async updatePhases(
    experimentId: string,
    phases: readonly Record<string, unknown>[],
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/api/v1/experiments/${encodeURIComponent(experimentId)}`,
      { phases },
      signal,
    );
  }

  async stopExperiment(
    experimentId: string,
    body: { reason: string; results: "dnf" | "won" | "lost" | "inconclusive" },
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/api/v1/experiments/${encodeURIComponent(experimentId)}/stop`,
      body,
      signal,
    );
  }

  async revertFeature(
    featureId: string,
    body: { comment: string; revision: number },
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/api/v2/features/${encodeURIComponent(featureId)}/revert`,
      body,
      signal,
    );
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (signal?.aborted) {
      throw new GrowthBookExperimentActionError(
        "GrowthBook request was cancelled before dispatch",
        "outage",
        "before_dispatch",
      );
    }
    const url = new URL(
      path.replace(/^\/+/, ""),
      ensureSlash(this.credential.baseUrl),
    );
    if (url.origin !== new URL(this.credential.baseUrl).origin) {
      throw new GrowthBookExperimentActionError(
        "GrowthBook path escaped the credential base URL",
        "host_rejected",
        "before_dispatch",
      );
    }
    const host = url.hostname.toLowerCase();
    if (!this.allowedHosts.includes(host)) {
      throw new GrowthBookExperimentActionError(
        "GrowthBook host is not allowlisted",
        "host_rejected",
        "before_dispatch",
      );
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    signal?.addEventListener("abort", onAbort);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    try {
      const response = await this.fetchImplementation(url, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.credential.apiKey}`,
          ...(payload ? { "content-type": "application/json" } : {}),
        },
        method,
        redirect: "manual",
        signal: controller.signal,
        ...(payload ? { body: payload } : {}),
      });
      if (
        response.type === "opaqueredirect" ||
        response.status === 0 ||
        (response.status >= 300 && response.status < 400)
      ) {
        throw new GrowthBookExperimentActionError(
          "GrowthBook redirect was refused",
          "host_rejected",
          method === "GET" ? "before_dispatch" : "after_dispatch",
        );
      }
      const text = await readBounded(
        response,
        GROWTHBOOK_WRITE_MAX_BODY_BYTES,
        method === "GET" ? "before_dispatch" : "after_dispatch",
      );
      if (!response.ok) {
        throw classifyStatus(response.status, method !== "GET");
      }
      try {
        return text.length === 0 ? {} : JSON.parse(text);
      } catch (error) {
        throw new GrowthBookExperimentActionError(
          "GrowthBook response was not JSON",
          "malformed",
          method === "GET" ? "before_dispatch" : "after_dispatch",
          { cause: error },
        );
      }
    } catch (error) {
      if (error instanceof GrowthBookExperimentActionError) throw error;
      const aborted = controller.signal.aborted || signal?.aborted;
      this.logger?.warn(
        {
          eventType: "growthbook.experiment_action.transport_failed",
          host,
          method,
          path,
        },
        "GrowthBook experiment action transport failed",
      );
      throw new GrowthBookExperimentActionError(
        aborted ? "GrowthBook request timed out" : "GrowthBook request failed",
        "outage",
        method === "GET" ? "before_dispatch" : "after_dispatch",
        { cause: error },
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

export function providerResponseDigest(value: unknown): string {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

function classifyStatus(
  status: number,
  dispatched: boolean,
): GrowthBookExperimentActionError {
  const phase = dispatched ? "after_dispatch" : "before_dispatch";
  if (status === 401 || status === 403) {
    return new GrowthBookExperimentActionError(
      "GrowthBook rejected credentials",
      "authorization",
      "before_dispatch",
    );
  }
  if (status === 404) {
    return new GrowthBookExperimentActionError(
      "GrowthBook resource was not found",
      "not_found",
      phase,
    );
  }
  if (status === 409 || status === 422) {
    return new GrowthBookExperimentActionError(
      "GrowthBook rejected the mutation",
      "conflict",
      phase,
    );
  }
  if (status === 429) {
    return new GrowthBookExperimentActionError(
      "GrowthBook rate limited the request",
      "rate_limit",
      "before_dispatch",
    );
  }
  return new GrowthBookExperimentActionError(
    "GrowthBook request failed",
    "outage",
    status >= 500 && dispatched ? "after_dispatch" : "before_dispatch",
  );
}

async function readBounded(
  response: Response,
  maxBytes: number,
  phase: "before_dispatch" | "after_dispatch",
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new GrowthBookExperimentActionError(
        "GrowthBook response exceeded the size bound",
        "malformed",
        phase,
      );
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function absentVariations(): Array<{
  id: string;
  key: string;
  name: string;
  value: string;
}> {
  return [
    { id: "control", key: "control", name: "Control", value: "control" },
    {
      id: "treatment",
      key: "treatment",
      name: "Treatment",
      value: "treatment",
    },
  ];
}

function environmentEnabled(
  body: Record<string, unknown>,
  environmentId: string,
): boolean {
  const environments = body.environments;
  if (
    !environments ||
    typeof environments !== "object" ||
    Array.isArray(environments)
  ) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook feature environments were missing",
      "malformed",
      "before_dispatch",
    );
  }
  const environment = (environments as Record<string, unknown>)[environmentId];
  if (
    !environment ||
    typeof environment !== "object" ||
    Array.isArray(environment)
  ) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook environment was missing from the feature",
      "malformed",
      "before_dispatch",
    );
  }
  const enabled = (environment as Record<string, unknown>).enabled;
  if (typeof enabled !== "boolean") {
    throw new GrowthBookExperimentActionError(
      "feature environment enabled flag is malformed",
      "malformed",
      "before_dispatch",
    );
  }
  return enabled;
}

function revisionNumbers(body: unknown): number[] {
  const record = asRecord(body, "revisions");
  if (!Array.isArray(record.revisions)) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook feature revisions are malformed",
      "malformed",
      "before_dispatch",
    );
  }
  return record.revisions.map((item) => {
    const version = asRecord(item, "revision").version;
    if (
      typeof version !== "number" ||
      !Number.isInteger(version) ||
      version < 1
    ) {
      throw new GrowthBookExperimentActionError(
        "GrowthBook feature revision version is malformed",
        "malformed",
        "before_dispatch",
      );
    }
    return version;
  });
}

function variationValue(value: unknown): string {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  if (value && typeof value === "object") return JSON.stringify(value);
  throw new GrowthBookExperimentActionError(
    "variation value is malformed",
    "malformed",
    "before_dispatch",
  );
}

function hashVersionOf(value: unknown): 1 | 2 {
  if (value === 1 || value === 2) return value;
  throw new GrowthBookExperimentActionError(
    "hashVersion is malformed",
    "malformed",
    "before_dispatch",
  );
}

function ensureSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

export async function readGrowthBookSnapshot(
  client: GrowthBookExperimentActions,
  input: {
    applicationId: string;
    connectionId: string;
    projectId: string;
    environmentId: string;
    featureId: string;
  },
  signal?: AbortSignal,
): Promise<GrowthBookFeatureExperimentSnapshot> {
  let feature: unknown;
  try {
    feature = await client.readFeature(input.featureId, signal);
  } catch (error) {
    if (
      error instanceof GrowthBookExperimentActionError &&
      error.code === "not_found"
    ) {
      const empty = {
        activePhase: null,
        environmentEnabled: false,
        featureValueType: "string" as const,
        historicalPhases: [],
        identity: {
          applicationId: input.applicationId,
          assignmentConfigurationSha256: assignmentDigest({
            experimentId: null,
            featureId: input.featureId,
            phase: null,
            status: "absent",
            variations: absentVariations(),
          }),
          environmentId: input.environmentId,
          experimentId: null,
          featureId: input.featureId,
          integrationConnectionId: input.connectionId,
          projectId: input.projectId,
          providerRevision: 0,
        },
        observedAt: new Date().toISOString(),
        providerResponseDigest: providerResponseDigest({ absent: true }),
        rollbackRevisions: [],
        status: "absent" as const,
        variations: absentVariations(),
      };
      return parseSnapshot(empty);
    }
    throw error;
  }
  const featureRecord = asRecord(feature, "feature");
  const body = asRecord(featureRecord.feature ?? feature, "feature");
  const revision = numberField(body.revision ?? body.version, "revision");
  const experimentId = referencedExperimentId(body, input.environmentId);
  const experiment = experimentId
    ? asRecord(await client.readExperiment(experimentId, signal), "experiment")
    : null;
  const experimentBody = experiment
    ? asRecord(experiment.experiment ?? experiment, "experiment")
    : null;
  if (experimentBody && experimentBody.project !== input.projectId) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook experiment project did not match the application mapping",
      "malformed",
      "before_dispatch",
    );
  }
  const phase = experimentBody ? currentPhase(experimentBody) : null;
  const variations = experimentBody
    ? variationsOf(
        experimentBody,
        servedVariationValues(body, input.environmentId),
      )
    : absentVariations();
  const status = experimentBody ? statusOf(experimentBody) : "absent";
  const historicalPhases = experimentBody ? closedPhases(experimentBody) : [];
  if (historicalPhases.length > GROWTHBOOK_MAX_HISTORICAL_PHASES) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook experiment has too many historical phases to manage safely",
      "unsupported",
      "before_dispatch",
    );
  }
  const revisions = revisionNumbers(
    await client.listFeatureRevisions(input.featureId, signal),
  );
  const snapshot = {
    activePhase: phase,
    environmentEnabled: environmentEnabled(body, input.environmentId),
    featureValueType: valueTypeOf(body),
    historicalPhases,
    identity: {
      applicationId: input.applicationId,
      assignmentConfigurationSha256: assignmentDigest({
        experimentId,
        featureId: input.featureId,
        phase,
        status,
        variations,
      }),
      environmentId: input.environmentId,
      experimentId,
      featureId: stringField(body.id, "feature.id"),
      integrationConnectionId: input.connectionId,
      projectId: input.projectId,
      providerRevision: revision,
    },
    observedAt: new Date().toISOString(),
    providerResponseDigest: providerResponseDigest(feature),
    rollbackRevisions: revisions.filter((version) => version !== revision),
    status,
    variations,
  };
  if (snapshot.identity.featureId !== input.featureId) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook feature id did not match the request",
      "malformed",
      "before_dispatch",
    );
  }
  if (typeof body.project !== "string" || body.project !== input.projectId) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook project did not match the application mapping",
      "malformed",
      "before_dispatch",
    );
  }
  return parseSnapshot(snapshot);
}

function parseSnapshot(value: unknown): GrowthBookFeatureExperimentSnapshot {
  const parsed = GrowthBookFeatureExperimentSnapshotSchema.safeParse(value);
  if (!parsed.success) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook snapshot did not match the supported schema",
      "malformed",
      "before_dispatch",
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new GrowthBookExperimentActionError(
      `GrowthBook ${label} response was malformed`,
      "malformed",
      "before_dispatch",
    );
  }
  return value as Record<string, unknown>;
}

function stringField(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new GrowthBookExperimentActionError(
      `GrowthBook ${label} was missing`,
      "malformed",
      "before_dispatch",
    );
  }
  return value;
}

function referencedExperimentId(
  feature: Record<string, unknown>,
  environmentId: string,
): string | null {
  if (!Array.isArray(feature.rules)) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook feature rules were missing",
      "malformed",
      "before_dispatch",
    );
  }
  const matching = feature.rules
    .map((item) => asRecord(item, "feature rule"))
    .filter(
      (rule) =>
        ruleMatchesEnvironment(rule, environmentId) &&
        (rule.type === "experiment-ref" || rule.type === "experiment"),
    );
  if (matching.length > 1) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook feature has ambiguous experiment rules",
      "unsupported",
      "before_dispatch",
    );
  }
  const rule = matching[0];
  if (!rule) return null;
  if (rule.type !== "experiment-ref") {
    throw new GrowthBookExperimentActionError(
      "Inline feature experiments cannot be managed by experiment endpoints",
      "unsupported",
      "before_dispatch",
    );
  }
  return stringField(rule.experimentId, "experiment rule id");
}

function numberField(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new GrowthBookExperimentActionError(
      `GrowthBook ${label} was missing`,
      "malformed",
      "before_dispatch",
    );
  }
  return value;
}

function valueTypeOf(body: Record<string, unknown>) {
  const value = body.valueType;
  if (
    value === "boolean" ||
    value === "string" ||
    value === "number" ||
    value === "json"
  ) {
    return value;
  }
  throw new GrowthBookExperimentActionError(
    "GrowthBook feature value type was missing",
    "malformed",
    "before_dispatch",
  );
}

function statusOf(body: Record<string, unknown>) {
  const value = body.status;
  if (value === "draft" || value === "running" || value === "stopped")
    return value;
  throw new GrowthBookExperimentActionError(
    "GrowthBook experiment status was missing",
    "malformed",
    "before_dispatch",
  );
}

function variationsOf(
  body: Record<string, unknown>,
  served: Map<string, string>,
) {
  if (!Array.isArray(body.variations) || body.variations.length < 2) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook variations were missing",
      "malformed",
      "before_dispatch",
    );
  }
  return body.variations.map((item) => {
    const variation = asRecord(item, "variation");
    const id = stringField(
      variation.variationId ?? variation.id,
      "variation.id",
    );
    const key = stringField(variation.key, "variation.key");
    const fromRule = served.get(id);
    if (fromRule === undefined) {
      throw new GrowthBookExperimentActionError(
        "GrowthBook feature rule omitted a served variation",
        "malformed",
        "before_dispatch",
      );
    }
    return {
      id,
      key,
      name: stringField(variation.name, "variation.name"),
      // Experiment variations expose id/key/name only. Served values live on
      // the linked feature's experiment-ref rule.
      value: fromRule,
    };
  });
}

function servedString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return variationValue(value);
}

function servedVariationValues(
  feature: Record<string, unknown>,
  environmentId: string,
): Map<string, string> {
  const byId = new Map<string, string>();
  if (!Array.isArray(feature.rules)) return byId;
  for (const item of feature.rules) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rule = item as Record<string, unknown>;
    if (!ruleMatchesEnvironment(rule, environmentId)) continue;
    if (rule.type === "experiment-ref" && Array.isArray(rule.variations)) {
      for (const entry of rule.variations) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
          continue;
        const row = entry as Record<string, unknown>;
        const served = servedString(row.value);
        if (typeof row.variationId === "string" && served) {
          byId.set(row.variationId, served);
        }
      }
    }
  }
  return byId;
}

function ruleMatchesEnvironment(
  rule: Record<string, unknown>,
  environmentId: string,
): boolean {
  if (!Array.isArray(rule.environments)) return true;
  return rule.environments.includes(environmentId);
}

function currentPhase(body: Record<string, unknown>) {
  const phases = phaseList(body);
  return phases.find((phase) => phase.dateEnded === null) ?? null;
}

function closedPhases(body: Record<string, unknown>) {
  return phaseList(body).filter((phase) => phase.dateEnded !== null);
}

function phaseList(body: Record<string, unknown>) {
  if (!Array.isArray(body.phases)) {
    throw new GrowthBookExperimentActionError(
      "GrowthBook phases were missing",
      "malformed",
      "before_dispatch",
    );
  }
  return body.phases.map((item) => {
    const phase = asRecord(item, "phase");
    const split = Array.isArray(phase.trafficSplit) ? phase.trafficSplit : [];
    return {
      coverage: typeof phase.coverage === "number" ? phase.coverage : 0,
      dateEnded: typeof phase.dateEnded === "string" ? phase.dateEnded : null,
      dateStarted: stringField(phase.dateStarted, "phase.dateStarted"),
      hashAttribute: stringField(body.hashAttribute, "hashAttribute"),
      hashVersion: hashVersionOf(body.hashVersion),
      name: stringField(phase.name, "phase.name"),
      targetingCondition:
        typeof phase.targetingCondition === "string"
          ? phase.targetingCondition
          : "{}",
      trafficSplit: split.map((entry) => {
        const row = asRecord(entry, "trafficSplit");
        return {
          variationId: stringField(row.variationId, "trafficSplit.variationId"),
          weight: typeof row.weight === "number" ? row.weight : 0,
        };
      }),
    };
  });
}
