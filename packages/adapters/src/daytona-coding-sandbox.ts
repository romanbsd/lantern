import { Daytona, V0_API_URL } from "@daytona/sdk";
import * as customSdk from "@daytona/sdk-custom";
import {
  DaytonaConnectionError,
  DaytonaError,
  DaytonaNotFoundError,
  DaytonaProcessExecutionTimeoutError,
  DaytonaTimeoutError,
  type Sandbox,
} from "@daytona/sdk/v0";
import {
  CodingSandboxProviderError,
  type CodingSandboxCloneRequest,
  type CodingSandboxCommandExecution,
  type CodingSandboxCreateSpec,
  type CodingSandboxNetworkSettings,
  type CodingSandboxObservedState,
  type CodingSandboxProvider,
} from "@lantern/contracts";

/**
 * Targets @daytona/sdk 2.22.0. The adapter is the only place provider
 * shapes exist; Lantern sees CodingSandboxObservedState and
 * CodingSandboxProviderError only.
 */
export const daytonaSdkVersion = "2.22.0";
export const daytonaCustomSdkVersion = "0.244.0";

export function usesDaytonaCloud(apiUrl?: string): boolean {
  return (
    apiUrl === undefined || apiUrl === V0_API_URL || apiUrl === `${V0_API_URL}/`
  );
}

export type DaytonaCodingSandboxConfig = {
  apiKey: string;
  apiUrl?: string;
  target?: string;
  /** Exactly one of snapshot or image selects the sandbox base. */
  snapshot?: string;
  image?: string;
};

type DaytonaSandbox = Pick<
  Sandbox,
  | "id"
  | "state"
  | "labels"
  | "cpu"
  | "memory"
  | "disk"
  | "public"
  | "networkBlockAll"
  | "networkAllowList"
  | "domainAllowList"
  | "volumes"
  | "autoDeleteInterval"
  | "autoDestroyAt"
  | "createdAt"
  | "refreshData"
  | "updateNetworkSettings"
> & {
  git: Pick<Sandbox["git"], "clone">;
  process: Pick<Sandbox["process"], "executeCommand">;
  fs: { downloadFile(remotePath: string, timeout?: number): Promise<Buffer> };
};

/** The subset of the Daytona client the adapter uses; injectable for tests. */
export type DaytonaClientLike = {
  create(params: Record<string, unknown>): Promise<DaytonaSandbox>;
  get(sandboxIdOrName: string): Promise<DaytonaSandbox>;
  list(query: {
    labels: Record<string, string>;
  }): AsyncIterableIterator<DaytonaSandbox>;
  stop(sandbox: DaytonaSandbox): Promise<void>;
  delete(
    sandbox: DaytonaSandbox,
    timeout?: number,
    wait?: boolean,
  ): Promise<void>;
};

function createClient(config: DaytonaCodingSandboxConfig): DaytonaClientLike {
  const { apiKey, apiUrl } = config;
  // SDK 2.x rejects custom URLs, even through .v0. Pass them verbatim to
  // the compatible client and never retry them against the Cloud endpoint.
  if (apiUrl !== undefined && !usesDaytonaCloud(apiUrl)) {
    if (!apiUrl.trim())
      throw new CodingSandboxProviderError(
        "Empty Daytona API URL",
        "daytona_invalid_url",
        "rejected",
      );
    return new customSdk.Daytona({ apiKey, apiUrl });
  }
  // The root SDK honors this process-wide development override even in v0.
  // Lantern routes jobs by explicit worker configuration only.
  if (process.env.DAYTONA_V0_API_URL?.trim()) {
    throw new CodingSandboxProviderError(
      "Use LANTERN_DAYTONA_API_URL to select a Daytona endpoint",
      "daytona_ambient_url",
      "rejected",
    );
  }
  return new Daytona({ apiKey }).v0;
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof DaytonaNotFoundError ||
    error instanceof customSdk.DaytonaNotFoundError
  );
}

const fileDownloadTimeoutSeconds = 60;
const deleteTimeoutSeconds = 120;

export class DaytonaCodingSandboxProvider implements CodingSandboxProvider {
  readonly provider = "daytona";
  private readonly client: DaytonaClientLike;

  constructor(
    private readonly config: DaytonaCodingSandboxConfig,
    client?: DaytonaClientLike,
  ) {
    if (!config.apiKey) {
      throw new CodingSandboxProviderError(
        "Daytona API key is not configured",
        "daytona_not_configured",
        "rejected",
      );
    }
    if (Boolean(config.snapshot) === Boolean(config.image)) {
      throw new CodingSandboxProviderError(
        "Configure exactly one of the Daytona snapshot or image",
        "daytona_base_ambiguous",
        "rejected",
      );
    }
    this.client = client ?? createClient(config);
  }

  async create(
    spec: CodingSandboxCreateSpec,
  ): Promise<CodingSandboxObservedState> {
    const base = this.config.snapshot
      ? { snapshot: this.config.snapshot }
      : {
          image: this.config.image,
          resources: {
            cpu: spec.resources.cpu,
            memory: spec.resources.memoryGiB,
            disk: spec.resources.diskGiB,
          },
        };
    const sandbox = await this.call("create", () =>
      this.client.create({
        ...base,
        ...(this.config.target ? { target: this.config.target } : {}),
        labels: spec.labels,
        // Deleted as soon as it stops; the wall-clock TTL bounds a lost worker.
        ephemeral: true,
        autoDeleteInterval: 0,
        autoStopInterval: spec.autoStopMinutes,
        ttlMinutes: spec.ttlMinutes,
        envVars: {},
        public: false,
        volumes: [],
        ...networkParams(spec.network),
      }),
    );
    return observe(sandbox);
  }

  async get(sandboxId: string): Promise<CodingSandboxObservedState | null> {
    try {
      return observe(await this.client.get(sandboxId));
    } catch (error) {
      if (isMissing(error)) return null;
      throw mapError("get", error);
    }
  }

  async findByLabels(
    labels: Record<string, string>,
  ): Promise<CodingSandboxObservedState[]> {
    return this.call("list", async () => {
      const found: CodingSandboxObservedState[] = [];
      for await (const sandbox of this.client.list({ labels })) {
        // List results omit network and volume fields.
        await sandbox.refreshData();
        found.push(observe(sandbox));
      }
      return found;
    });
  }

  async configureNetwork(
    sandboxId: string,
    network: CodingSandboxNetworkSettings,
  ): Promise<CodingSandboxObservedState> {
    const sandbox = await this.sandbox(sandboxId);
    await this.call("configure_network", async () => {
      await sandbox.updateNetworkSettings(networkParams(network));
      await sandbox.refreshData();
    });
    return observe(sandbox);
  }

  async cloneRepository(
    sandboxId: string,
    request: CodingSandboxCloneRequest,
  ): Promise<void> {
    const sandbox = await this.sandbox(sandboxId);
    await this.call("clone", () =>
      sandbox.git.clone(
        request.url,
        request.path,
        request.branch,
        request.commitSha,
        request.credentials?.username,
        request.credentials?.password,
      ),
    );
  }

  async executeCommand(
    sandboxId: string,
    request: {
      command: string;
      cwd: string;
      timeoutSeconds: number;
      maxOutputBytes: number;
      env: Record<string, string>;
    },
  ): Promise<CodingSandboxCommandExecution> {
    const sandbox = await this.sandbox(sandboxId);
    try {
      const response = await sandbox.process.executeCommand(
        request.command,
        request.cwd,
        request.env,
        request.timeoutSeconds,
      );
      return {
        ...bound(response.result, request.maxOutputBytes),
        exitCode: response.exitCode,
        timedOut: false,
      };
    } catch (error) {
      // The daemon enforces the timeout and kills the process before replying.
      if (
        error instanceof DaytonaProcessExecutionTimeoutError ||
        error instanceof customSdk.DaytonaProcessExecutionTimeoutError
      ) {
        return {
          exitCode: null,
          output: "",
          outputBytes: 0,
          outputTruncated: false,
          timedOut: true,
        };
      }
      throw mapError("execute", error);
    }
  }

  async readFile(
    sandboxId: string,
    path: string,
    maxBytes: number,
  ): Promise<Uint8Array> {
    const sandbox = await this.sandbox(sandboxId);
    // ponytail: the SDK buffers the whole file; the size check is after download.
    // Collection keeps files small (patch/list outputs); stream if that changes.
    const bytes = await this.call("read_file", () =>
      sandbox.fs.downloadFile(path, fileDownloadTimeoutSeconds),
    );
    if (bytes.byteLength > maxBytes) {
      throw new CodingSandboxProviderError(
        "Sandbox file exceeds the read limit",
        "file_too_large",
        "rejected",
      );
    }
    return new Uint8Array(bytes);
  }

  async stop(sandboxId: string): Promise<void> {
    const sandbox = await this.sandbox(sandboxId);
    await this.call("stop", () => this.client.stop(sandbox));
  }

  async delete(sandboxId: string): Promise<void> {
    let sandbox: DaytonaSandbox;
    try {
      sandbox = await this.client.get(sandboxId);
    } catch (error) {
      if (isMissing(error)) return;
      throw mapError("delete", error);
    }
    try {
      await this.client.delete(sandbox, deleteTimeoutSeconds, true);
    } catch (error) {
      if (isMissing(error)) return;
      throw mapError("delete", error);
    }
  }

  private async sandbox(sandboxId: string): Promise<DaytonaSandbox> {
    return this.call("get", () => this.client.get(sandboxId));
  }

  private async call<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw mapError(operation, error);
    }
  }
}

function networkParams(network: CodingSandboxNetworkSettings): {
  networkBlockAll: boolean;
  domainAllowList?: string;
} {
  return network.mode === "blocked"
    ? { networkBlockAll: true }
    : { networkBlockAll: false, domainAllowList: network.domains.join(",") };
}

function bound(
  text: string | undefined,
  maxBytes: number,
): { output: string; outputBytes: number; outputTruncated: boolean } {
  const bytes = Buffer.from(text ?? "", "utf8");
  if (bytes.byteLength <= maxBytes) {
    return {
      output: text ?? "",
      outputBytes: bytes.byteLength,
      outputTruncated: false,
    };
  }
  return {
    // A cut multi-byte sequence decodes to U+FFFD; the byte count stays exact.
    output: bytes.subarray(0, maxBytes).toString("utf8"),
    outputBytes: bytes.byteLength,
    outputTruncated: true,
  };
}

function splitList(value: string | undefined | null): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function observe(sandbox: DaytonaSandbox): CodingSandboxObservedState {
  return {
    sandboxId: sandbox.id,
    state: sandbox.state ?? "unknown",
    labels: { ...sandbox.labels },
    cpu: sandbox.cpu,
    memoryGiB: sandbox.memory,
    diskGiB: sandbox.disk,
    networkBlockAll: sandbox.networkBlockAll ?? false,
    domainAllowList: splitList(sandbox.domainAllowList),
    cidrAllowList: splitList(sandbox.networkAllowList),
    volumeCount: sandbox.volumes?.length ?? 0,
    public: sandbox.public,
    autoDeleteMinutes: sandbox.autoDeleteInterval ?? null,
    autoDestroyAt: sandbox.autoDestroyAt ?? null,
    createdAt: sandbox.createdAt ?? null,
  };
}

/**
 * Timeouts, lost connections and 5xx responses may have been applied by
 * Daytona, so they are ambiguous. Never includes provider bodies or headers.
 */
function mapError(
  operation: string,
  error: unknown,
): CodingSandboxProviderError {
  if (error instanceof CodingSandboxProviderError) return error;
  if (isMissing(error)) {
    return new CodingSandboxProviderError(
      `Daytona ${operation}: not found`,
      "daytona_not_found",
      "not_found",
    );
  }
  if (
    error instanceof DaytonaTimeoutError ||
    error instanceof DaytonaConnectionError ||
    error instanceof customSdk.DaytonaTimeoutError ||
    error instanceof customSdk.DaytonaConnectionError
  ) {
    return new CodingSandboxProviderError(
      `Daytona ${operation}: outcome unknown`,
      "daytona_unreachable",
      "ambiguous",
    );
  }
  if (
    error instanceof DaytonaError ||
    error instanceof customSdk.DaytonaError
  ) {
    const status = error.statusCode ?? 0;
    const ambiguous = status === 0 || status >= 500;
    return new CodingSandboxProviderError(
      `Daytona ${operation}: ${ambiguous ? "outcome unknown" : "rejected"} (${status ? String(status) : "no status"})`,
      `daytona_${status ? String(status) : "error"}`,
      ambiguous ? "ambiguous" : "rejected",
    );
  }
  // Unknown throwables (e.g. a bug in the SDK) could have left partial state.
  return new CodingSandboxProviderError(
    `Daytona ${operation}: unexpected failure`,
    "daytona_unexpected",
    "ambiguous",
  );
}
