import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import { RepositoryBindingIdSchema } from "./identifiers.js";

/**
 * M15-S02a: isolated coding jobs that produce a reviewable patch artifact.
 * Lantern owns scope, lifecycle, policy, admission, cancellation, artifacts,
 * and audit; the sandbox provider only runs an isolated filesystem/process.
 * Nothing here pushes a branch, opens a pull request, or writes to an
 * external repository.
 */
export const codingSandboxSchemaVersion = "1.0.0";
export const codingSandboxJobCapability = "coding_sandbox.job.execute";

export const CodingSandboxJobIdSchema = z.uuid().brand<"CodingSandboxJobId">();
export type CodingSandboxJobId = z.infer<typeof CodingSandboxJobIdSchema>;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
/** Exact 40-hex commit id: abbreviations, refs, and ranges are not commits. */
export const GitCommitShaSchema = z.string().regex(/^[a-f0-9]{40}$/);

// Same subset of git check-ref-format as repository bindings: the policy's
// base branch must also be one of the binding's allowed base branches.
const GitBranchNameSchema = z
  .string()
  .min(1)
  .max(250)
  .regex(
    /^(?!\/)(?!.*\/$)(?!.*\/\/)(?!.*\.\.)(?!.*@\{)(?!\.)(?!.*\/\.)(?!.*\.$)(?!.*\.lock(?:\/|$))[^\s~^:?*[\\\p{Cc}]+$/u,
  );

/** Deterministic job branch; never pushed. */
export function codingSandboxBranchName(jobId: string): string {
  return `lantern/job/${jobId}`;
}

export function codingSandboxArtifactKey(
  applicationId: string,
  jobId: string,
  kind: CodingSandboxArtifactKind,
): string {
  return `applications/${applicationId}/coding-jobs/${jobId}/${codingSandboxArtifactFileNames[kind]}`;
}

export const CodingSandboxArtifactKindSchema = z.enum([
  "manifest",
  "patch",
  "transcript",
]);
export type CodingSandboxArtifactKind = z.infer<
  typeof CodingSandboxArtifactKindSchema
>;
export const codingSandboxArtifactFileNames = {
  manifest: "manifest.json",
  patch: "changes.patch",
  transcript: "transcript.jsonl",
} as const satisfies Record<CodingSandboxArtifactKind, string>;

/**
 * Platform ceilings. A policy may be tighter, never looser: these bound what
 * an operator can approve regardless of what a request or repository asks.
 */
export const codingSandboxLimits = {
  maxJobDurationSeconds: 3_600,
  maxTtlMinutes: 180,
  maxCpu: 4,
  maxMemoryGiB: 8,
  maxDiskGiB: 10,
  maxCommands: 20,
  maxCommandTimeoutSeconds: 1_800,
  maxOutputBytes: 1_048_576,
  maxChangedFiles: 200,
  maxPatchBytes: 2_097_152,
  maxFileBytes: 1_048_576,
  maxPathPatterns: 100,
  maxAllowedDomains: 20,
  maxCommandLength: 2_000,
} as const;

export const CodingSandboxRoleSchema = z.enum([
  "planner",
  "implementer",
  "reviewer",
]);
export type CodingSandboxRole = z.infer<typeof CodingSandboxRoleSchema>;

export const CodingSandboxJobStateSchema = z.enum([
  "queued",
  "provisioning",
  "cloning",
  "running",
  "collecting",
  "completed",
  "failed",
  "cancelled",
  "reconciling",
]);
export type CodingSandboxJobState = z.infer<typeof CodingSandboxJobStateSchema>;
export const codingSandboxTerminalStates = [
  "completed",
  "failed",
  "cancelled",
] as const satisfies readonly CodingSandboxJobState[];

/**
 * An exact hostname, or `*.` plus at least two labels (`*.npmjs.org`). A bare
 * `*`, a TLD wildcard (`*.com`), IP literals, ports, and schemes are refused:
 * the allowlist names hosts, not networks.
 */
const DOMAIN_PATTERN =
  /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const CodingSandboxDomainSchema = z
  .string()
  .max(253)
  .regex(DOMAIN_PATTERN)
  .refine(
    (domain) =>
      !domain.startsWith("*.") || domain.slice(2).split(".").length >= 2,
    "Wildcard domains must name at least a registrable domain",
  );

function uniqueSorted<T extends z.ZodType<string>>(
  item: T,
  bounds: { min: number; max: number },
) {
  return z
    .array(item)
    .min(bounds.min)
    .max(bounds.max)
    .superRefine((values, context) => {
      if (new Set(values).size !== values.length)
        context.addIssue({ code: "custom", message: "Entries must be unique" });
    })
    .transform((values) => [...values].sort());
}

export const CodingSandboxNetworkPolicySchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("blocked") }).strict(),
  z
    .object({
      mode: z.literal("domain_allowlist"),
      domains: uniqueSorted(CodingSandboxDomainSchema, {
        min: 1,
        max: codingSandboxLimits.maxAllowedDomains,
      }),
    })
    .strict(),
]);
export type CodingSandboxNetworkPolicy = z.infer<
  typeof CodingSandboxNetworkPolicySchema
>;

// Repository-relative glob (node:path matchesGlob syntax). Absolute paths,
// parent traversal, backslashes, and control characters are never patterns.
const PathPatternSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\\\p{Cc}]+$/u);

const positiveInt = (max: number) => z.number().int().min(1).max(max);

export const CodingSandboxPolicyBodySchema = z
  .object({
    schemaVersion: z.literal(codingSandboxSchemaVersion),
    baseBranch: GitBranchNameSchema,
    maxJobDurationSeconds: z
      .number()
      .int()
      .min(60)
      .max(codingSandboxLimits.maxJobDurationSeconds),
    ttlMinutes: positiveInt(codingSandboxLimits.maxTtlMinutes),
    resources: z
      .object({
        cpu: positiveInt(codingSandboxLimits.maxCpu),
        memoryGiB: positiveInt(codingSandboxLimits.maxMemoryGiB),
        diskGiB: positiveInt(codingSandboxLimits.maxDiskGiB),
      })
      .strict(),
    maxCommands: positiveInt(codingSandboxLimits.maxCommands),
    commandTimeoutSeconds: positiveInt(
      codingSandboxLimits.maxCommandTimeoutSeconds,
    ),
    maxOutputBytes: positiveInt(codingSandboxLimits.maxOutputBytes),
    maxChangedFiles: positiveInt(codingSandboxLimits.maxChangedFiles),
    maxPatchBytes: positiveInt(codingSandboxLimits.maxPatchBytes),
    maxFileBytes: positiveInt(codingSandboxLimits.maxFileBytes),
    allowedPathPatterns: uniqueSorted(PathPatternSchema, {
      min: 1,
      max: codingSandboxLimits.maxPathPatterns,
    }),
    forbiddenPathPatterns: uniqueSorted(PathPatternSchema, {
      min: 0,
      max: codingSandboxLimits.maxPathPatterns,
    }),
    network: CodingSandboxNetworkPolicySchema,
    dependencyInstallation: z.boolean(),
    /** Roles whose changed files may become an accepted patch. */
    mutationRoles: uniqueSorted(CodingSandboxRoleSchema, { min: 0, max: 3 }),
  })
  .strict()
  .superRefine((policy, context) => {
    if (policy.ttlMinutes * 60 < policy.maxJobDurationSeconds)
      context.addIssue({
        code: "custom",
        path: ["ttlMinutes"],
        message: "Sandbox TTL must cover the maximum job duration",
      });
    if (policy.commandTimeoutSeconds > policy.maxJobDurationSeconds)
      context.addIssue({
        code: "custom",
        path: ["commandTimeoutSeconds"],
        message: "A command timeout cannot exceed the job duration",
      });
    if (policy.maxFileBytes > policy.maxPatchBytes)
      context.addIssue({
        code: "custom",
        path: ["maxFileBytes"],
        message: "A file limit cannot exceed the patch limit",
      });
  });
export type CodingSandboxPolicyBody = z.infer<
  typeof CodingSandboxPolicyBodySchema
>;

export const CodingSandboxPolicyCreateRequestSchema = z
  .object({
    repositoryBindingId: RepositoryBindingIdSchema,
    /** Explicit immutable revision; a reused revision must match exactly. */
    revision: positiveInt(1_000_000),
    policy: CodingSandboxPolicyBodySchema,
  })
  .strict();
export type CodingSandboxPolicyCreateRequest = z.input<
  typeof CodingSandboxPolicyCreateRequestSchema
>;

export type CodingSandboxPolicy = {
  id: string;
  companyId: string;
  applicationId: string;
  repositoryBindingId: string;
  revision: number;
  policy: CodingSandboxPolicyBody;
  policySha256: string;
  createdBy: string;
  createdAt: string;
};

export const CodingSandboxCommandStepSchema = z
  .object({
    command: z
      .string()
      .min(1)
      .max(codingSandboxLimits.maxCommandLength)
      .regex(/^[^\0]+$/),
    timeoutSeconds: positiveInt(codingSandboxLimits.maxCommandTimeoutSeconds),
  })
  .strict();
export type CodingSandboxCommandStep = z.infer<
  typeof CodingSandboxCommandStepSchema
>;

const CorrelationTokenSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

/**
 * Strict by design: there is no field for a clone URL, image, environment,
 * volume, host path, Docker socket, privilege, SSH access, or provider
 * option. Anything not named here is rejected, never ignored.
 */
export const CodingSandboxJobRequestSchema = z
  .object({
    requestId: z.uuid(),
    repositoryBindingId: RepositoryBindingIdSchema,
    baseCommitSha: GitCommitShaSchema,
    role: CodingSandboxRoleSchema,
    objective: z.string().trim().min(1).max(4_000),
    acceptanceCriteria: z
      .array(z.string().trim().min(1).max(500))
      .min(1)
      .max(20),
    commands: z
      .array(CodingSandboxCommandStepSchema)
      .min(1)
      .max(codingSandboxLimits.maxCommands),
    policyRevision: positiveInt(1_000_000),
    policySha256: Sha256Schema,
    /** Optional narrowing of the policy's domain allowlist. */
    networkDomains: uniqueSorted(CodingSandboxDomainSchema, {
      min: 1,
      max: codingSandboxLimits.maxAllowedDomains,
    }).optional(),
    parentJobId: CodingSandboxJobIdSchema.optional(),
    runId: z.uuid().optional(),
    traceId: CorrelationTokenSchema.optional(),
    causationId: CorrelationTokenSchema.optional(),
    correlationId: CorrelationTokenSchema.optional(),
  })
  .strict();
export type CodingSandboxJobRequest = z.infer<
  typeof CodingSandboxJobRequestSchema
>;
export type CodingSandboxJobRequestInput = z.input<
  typeof CodingSandboxJobRequestSchema
>;

export const CodingSandboxJobCancelRequestSchema = z
  .object({
    requestId: z.uuid(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type CodingSandboxJobCancelRequest = z.input<
  typeof CodingSandboxJobCancelRequestSchema
>;

export const CodingSandboxFindingSchema = z
  .object({
    code: z.string().min(1).max(100),
    severity: z.enum(["block", "warning"]),
    message: z.string().min(1).max(500),
    path: z.string().max(4_096).optional(),
  })
  .strict();
export type CodingSandboxFinding = z.infer<typeof CodingSandboxFindingSchema>;

export const CodingSandboxChangedFileSchema = z
  .object({
    path: z.string().min(1).max(4_096),
    previousPath: z.string().min(1).max(4_096).optional(),
    status: z.enum(["added", "modified", "deleted", "renamed", "type_changed"]),
    kind: z.enum(["file", "executable", "symlink", "submodule"]),
    previousKind: z
      .enum(["file", "executable", "symlink", "submodule"])
      .optional(),
    binary: z.boolean(),
  })
  .strict();
export type CodingSandboxChangedFile = z.infer<
  typeof CodingSandboxChangedFileSchema
>;

export const CodingSandboxCommandOutcomeSchema = z
  .object({
    index: z.number().int().min(0),
    commandSha256: Sha256Schema,
    status: z.enum([
      "running",
      "succeeded",
      "failed",
      "timed_out",
      "cancelled",
      "ambiguous",
      "skipped",
    ]),
    exitCode: z.number().int().nullable(),
    startedAt: IsoDateTimeSchema.nullable(),
    finishedAt: IsoDateTimeSchema.nullable(),
    outputBytes: z.number().int().min(0),
    outputTruncated: z.boolean(),
  })
  .strict();
export type CodingSandboxCommandOutcome = z.infer<
  typeof CodingSandboxCommandOutcomeSchema
>;

export const CodingSandboxTerminalClassificationSchema = z.enum([
  "patch_ready",
  "no_changes",
  "policy_rejected",
  "command_failed",
  "timed_out",
  "cancelled",
  "provider_failed",
  "interrupted",
]);
export type CodingSandboxTerminalClassification = z.infer<
  typeof CodingSandboxTerminalClassificationSchema
>;

export const CodingSandboxCleanupStatusSchema = z.enum([
  "pending",
  "not_required",
  "deleted",
  "failed",
]);
export type CodingSandboxCleanupStatus = z.infer<
  typeof CodingSandboxCleanupStatusSchema
>;

const ArtifactDigestSchema = z
  .object({
    objectKey: z.string().min(1).max(1_024),
    sha256: Sha256Schema,
    byteSize: z.number().int().min(0),
  })
  .strict();

/**
 * The manifest binds everything a reviewer needs to trust (or distrust) the
 * patch: exact scope, repository identity, base commit, policy digest,
 * command outcomes, changed files, and the digests of the other artifacts.
 */
export const CodingSandboxManifestSchema = z
  .object({
    kind: z.literal("coding_sandbox_manifest"),
    schemaVersion: z.literal(codingSandboxSchemaVersion),
    jobId: CodingSandboxJobIdSchema,
    applicationId: z.uuid(),
    repositoryBindingId: RepositoryBindingIdSchema,
    repositoryIdentity: z.string().min(1).max(200),
    role: CodingSandboxRoleSchema,
    baseBranch: GitBranchNameSchema,
    baseCommitSha: GitCommitShaSchema,
    branchName: z.string().min(1).max(300),
    finalHeadSha: GitCommitShaSchema.nullable(),
    policyRevision: z.number().int().positive(),
    policySha256: Sha256Schema,
    provider: z.string().min(1).max(50),
    providerSandboxId: z.string().min(1).max(200).nullable(),
    commands: z.array(CodingSandboxCommandOutcomeSchema),
    changedFiles: z.array(CodingSandboxChangedFileSchema),
    findings: z.array(CodingSandboxFindingSchema),
    patch: ArtifactDigestSchema.nullable(),
    transcript: ArtifactDigestSchema,
    classification: CodingSandboxTerminalClassificationSchema,
    cleanupStatus: CodingSandboxCleanupStatusSchema,
    pushed: z.literal(false),
    createdAt: IsoDateTimeSchema,
    startedAt: IsoDateTimeSchema.nullable(),
    finishedAt: IsoDateTimeSchema,
  })
  .strict();
export type CodingSandboxManifest = z.infer<typeof CodingSandboxManifestSchema>;

export type CodingSandboxJobResult = {
  baseCommitSha: string;
  branchName: string;
  finalHeadSha: string | null;
  changedFiles: CodingSandboxChangedFile[];
  patch: { sha256: string; byteSize: number } | null;
  transcript: { sha256: string; byteSize: number } | null;
  manifestSha256: string | null;
  commands: CodingSandboxCommandOutcome[];
  findings: CodingSandboxFinding[];
  artifactKeys: Partial<Record<CodingSandboxArtifactKind, string>>;
  cleanupStatus: CodingSandboxCleanupStatus;
  classification: CodingSandboxTerminalClassification;
};

// ---------------------------------------------------------------------------
// Provider-neutral sandbox port. Adapter SDK types never cross this boundary.
// ---------------------------------------------------------------------------

export type CodingSandboxNetworkSettings =
  { mode: "blocked" } | { mode: "domain_allowlist"; domains: string[] };

export type CodingSandboxCreateSpec = {
  /** Exact labels; reconciliation finds an ambiguous create by these. */
  labels: Record<string, string>;
  resources: { cpu: number; memoryGiB: number; diskGiB: number };
  ttlMinutes: number;
  autoStopMinutes: number;
  network: CodingSandboxNetworkSettings;
};

/** What the provider reports after a refresh; verified, never assumed. */
export type CodingSandboxObservedState = {
  sandboxId: string;
  state: string;
  labels: Record<string, string>;
  cpu: number;
  memoryGiB: number;
  diskGiB: number;
  networkBlockAll: boolean;
  domainAllowList: string[];
  cidrAllowList: string[];
  volumeCount: number;
  public: boolean;
  autoDeleteMinutes: number | null;
  autoDestroyAt: string | null;
  createdAt: string | null;
};

export type CodingSandboxCommandExecution = {
  exitCode: number | null;
  output: string;
  outputBytes: number;
  outputTruncated: boolean;
  timedOut: boolean;
};

export type CodingSandboxCloneRequest = {
  url: string;
  path: string;
  branch: string;
  commitSha: string;
  /** Short-lived, host-scoped credential; sent only through the SDK. */
  credentials?: { username: string; password: string };
};

/**
 * `outcome: "ambiguous"` means the provider may or may not have applied the
 * operation; callers reconcile and must never blindly replay it.
 */
export class CodingSandboxProviderError extends Error {
  override readonly name = "CodingSandboxProviderError";
  constructor(
    message: string,
    readonly code: string,
    readonly outcome: "rejected" | "ambiguous" | "not_found",
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface CodingSandboxProvider {
  readonly provider: string;
  create(spec: CodingSandboxCreateSpec): Promise<CodingSandboxObservedState>;
  get(sandboxId: string): Promise<CodingSandboxObservedState | null>;
  findByLabels(
    labels: Record<string, string>,
  ): Promise<CodingSandboxObservedState[]>;
  configureNetwork(
    sandboxId: string,
    network: CodingSandboxNetworkSettings,
  ): Promise<CodingSandboxObservedState>;
  cloneRepository(
    sandboxId: string,
    request: CodingSandboxCloneRequest,
  ): Promise<void>;
  executeCommand(
    sandboxId: string,
    request: {
      command: string;
      cwd: string;
      timeoutSeconds: number;
      maxOutputBytes: number;
      env: Record<string, string>;
    },
  ): Promise<CodingSandboxCommandExecution>;
  readFile(
    sandboxId: string,
    path: string,
    maxBytes: number,
  ): Promise<Uint8Array>;
  stop(sandboxId: string): Promise<void>;
  delete(sandboxId: string): Promise<void>;
}
