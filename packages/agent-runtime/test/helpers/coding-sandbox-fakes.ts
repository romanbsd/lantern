import {
  CodingSandboxProviderError,
  type ArtifactBlobPut,
  type CodingSandboxCommandExecution,
  type CodingSandboxCreateSpec,
  type CodingSandboxNetworkSettings,
  type CodingSandboxObservedState,
  type CodingSandboxProvider,
} from "@lantern/contracts";

type WorkspaceChange = { path: string; body: string; mode?: string };
type Sandbox = CodingSandboxObservedState & {
  files: Map<string, Uint8Array>;
  changes: WorkspaceChange[];
};
type CommandScript = (
  sandbox: Sandbox,
  env: Record<string, string>,
) => CodingSandboxCommandExecution | Promise<CodingSandboxCommandExecution>;

/** Scripted provider: the sandbox is simulated, the protocol is exercised. */
export class FakeProvider implements CodingSandboxProvider {
  readonly provider = "fake";
  sandboxes = new Map<string, Sandbox>();
  executions: { command: string; env: Record<string, string> }[] = [];
  creates: CodingSandboxCreateSpec[] = [];
  deletes: string[] = [];
  clones: { url: string; password?: string }[] = [];
  createFailure: CodingSandboxProviderError | null = null;
  deleteFailures = 0;
  ignoreNetworkUpdates = false;
  public = false;
  scripts = new Map<string, CommandScript>();
  private counter = 0;

  constructor(private readonly headSha = "a".repeat(40)) {}

  async create(spec: CodingSandboxCreateSpec) {
    this.creates.push(spec);
    const now = Date.now();
    const sandbox: Sandbox = {
      sandboxId: `sb-${String(++this.counter)}`,
      state: "started",
      labels: { ...spec.labels, "code-toolbox-language": "python" },
      cpu: spec.resources.cpu,
      memoryGiB: spec.resources.memoryGiB,
      diskGiB: spec.resources.diskGiB,
      ...networkState(spec.network),
      cidrAllowList: [],
      volumeCount: 0,
      public: this.public,
      autoDeleteMinutes: 0,
      autoDestroyAt: new Date(now + spec.ttlMinutes * 60_000).toISOString(),
      createdAt: new Date(now).toISOString(),
      files: new Map(),
      changes: [],
    };
    this.sandboxes.set(sandbox.sandboxId, sandbox);
    if (this.createFailure) throw this.createFailure;
    return snapshot(sandbox);
  }

  async get(id: string) {
    const sandbox = this.sandboxes.get(id);
    return sandbox ? snapshot(sandbox) : null;
  }

  async findByLabels(labels: Record<string, string>) {
    return [...this.sandboxes.values()]
      .filter((sandbox) =>
        Object.entries(labels).every(([k, v]) => sandbox.labels[k] === v),
      )
      .map(snapshot);
  }

  async configureNetwork(id: string, network: CodingSandboxNetworkSettings) {
    const sandbox = this.require(id);
    if (!this.ignoreNetworkUpdates)
      Object.assign(sandbox, networkState(network));
    return snapshot(sandbox);
  }

  async cloneRepository(
    id: string,
    request: { url: string; credentials?: { password: string } },
  ) {
    this.require(id).files.set(
      "workspace/repo/.git/config",
      Buffer.from('[core]\n\tbare = false\n[remote "origin"]\n'),
    );
    this.clones.push({
      url: request.url,
      ...(request.credentials
        ? { password: request.credentials.password }
        : {}),
    });
  }

  async executeCommand(
    id: string,
    request: { command: string; env: Record<string, string> },
  ): Promise<CodingSandboxCommandExecution> {
    const sandbox = this.require(id);
    this.executions.push({ command: request.command, env: request.env });
    if (request.command.includes("git remote remove origin")) {
      sandbox.files.set(
        "workspace/repo/.git/config",
        Buffer.from("[core]\n\tbare = false\n"),
      );
      return ok(`${this.headSha}\n`);
    }
    if (request.command.includes(".lantern-collect")) {
      collect(sandbox, this.headSha);
      return ok("");
    }
    const script = this.scripts.get(request.command);
    if (!script) throw new Error(`unscripted command ${request.command}`);
    return script(sandbox, request.env);
  }

  async readFile(id: string, path: string, maxBytes: number) {
    const bytes = this.require(id).files.get(path);
    if (!bytes)
      throw new CodingSandboxProviderError("missing", "missing", "rejected");
    if (bytes.byteLength > maxBytes)
      throw new CodingSandboxProviderError("big", "file_too_large", "rejected");
    return bytes;
  }

  async stop() {}

  async delete(id: string) {
    this.deletes.push(id);
    if (this.deleteFailures > 0) {
      this.deleteFailures -= 1;
      throw new CodingSandboxProviderError("slow", "daytona_503", "ambiguous");
    }
    this.sandboxes.delete(id);
  }

  private require(id: string): Sandbox {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox)
      throw new CodingSandboxProviderError(
        "gone",
        "daytona_not_found",
        "not_found",
      );
    return sandbox;
  }
}

function networkState(network: CodingSandboxNetworkSettings) {
  return network.mode === "blocked"
    ? { networkBlockAll: true, domainAllowList: [] as string[] }
    : { networkBlockAll: false, domainAllowList: [...network.domains] };
}

function snapshot(sandbox: Sandbox): CodingSandboxObservedState {
  const state: Partial<Sandbox> = { ...sandbox };
  delete state.files;
  delete state.changes;
  return structuredClone(state) as CodingSandboxObservedState;
}

export function ok(
  output: string,
  exitCode = 0,
): CodingSandboxCommandExecution {
  return {
    exitCode,
    output,
    outputBytes: Buffer.byteLength(output),
    outputTruncated: false,
    timedOut: false,
  };
}

/** Writes what the collection script would produce for the fake worktree. */
function collect(sandbox: Sandbox, headSha: string): void {
  const dir = "workspace/.lantern-collect";
  const patch = sandbox.changes
    .map(({ path, body }) => `diff --git a/${path} b/${path}\n+${body}\n`)
    .join("");
  const raw = sandbox.changes
    .map(
      ({ path, mode = "100644" }) =>
        `:${mode} ${mode} ${"0".repeat(40)} ${"1".repeat(40)} M\0${path}\0`,
    )
    .join("");
  const numstat = sandbox.changes.map(({ path }) => `1\t0\t${path}\0`).join("");
  sandbox.files.set(`${dir}/changes.patch`, Buffer.from(patch));
  sandbox.files.set(`${dir}/raw`, Buffer.from(raw));
  sandbox.files.set(`${dir}/numstat`, Buffer.from(numstat));
  sandbox.files.set(`${dir}/check`, Buffer.from(""));
  sandbox.files.set(`${dir}/head`, Buffer.from(`${headSha}\n`));
}

export class MemoryArtifacts {
  readonly backend = "memory";
  objects = new Map<string, ArtifactBlobPut>();
  failWith: Error | null = null;
  async put(input: ArtifactBlobPut) {
    if (this.failWith) throw this.failWith;
    this.objects.set(input.key, input);
  }
  async get(input: { key: string }) {
    return this.objects.get(input.key)!.bytes;
  }
  text(kind: string): string {
    const entry = [...this.objects.entries()].find(([key]) =>
      key.endsWith(kind),
    );
    return entry ? Buffer.from(entry[1].bytes).toString("utf8") : "";
  }
}
