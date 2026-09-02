import { normalizeError, type LanternLogger } from "@lantern/observability";

export type OpenSoulProject = {
  id: string;
  companyId: string;
  name: string;
  description: string | null;
  status: string;
};

export type OpenSoulProjectInput = {
  name: string;
  description: string;
  status?: "backlog" | "planned" | "in_progress" | "completed" | "cancelled";
};

export class OpenSoulResponseError extends Error {
  override readonly name = "OpenSoulResponseError";
  constructor(
    readonly status: number,
    readonly responseBody: string,
  ) {
    super(`OpenSoul request failed with ${String(status)}`);
  }
}

export class OpenSoulControlPlaneAdapter {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly serviceToken: () => Promise<string>,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("OpenSoul URL must use HTTP or HTTPS");
    }
    this.baseUrl = parsed.href.replace(/\/$/, "");
  }

  async listProjects(companyId: string): Promise<readonly OpenSoulProject[]> {
    return this.request<OpenSoulProject[]>(
      "GET",
      `/api/companies/${encodeURIComponent(companyId)}/projects`,
    );
  }

  async createProject(
    companyId: string,
    input: OpenSoulProjectInput,
  ): Promise<OpenSoulProject> {
    return this.request<OpenSoulProject>(
      "POST",
      `/api/companies/${encodeURIComponent(companyId)}/projects`,
      {
        name: input.name,
        description: input.description,
        status: input.status ?? "backlog",
      },
    );
  }

  async getProject(projectId: string): Promise<OpenSoulProject> {
    return this.request<OpenSoulProject>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}`,
    );
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const startedAt = Date.now();
    this.logger?.info(
      { eventType: "adapter.opensoul.started", method, path },
      "OpenSoul request started",
    );
    try {
      const token = await this.serviceToken();
      const response = await this.fetchImplementation(
        `${this.baseUrl}${path}`,
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!response.ok) {
        this.logger?.warn(
          {
            eventType: "adapter.opensoul.rejected",
            method,
            path,
            statusCode: response.status,
            durationMs: Date.now() - startedAt,
          },
          "OpenSoul request was rejected",
        );
        throw new OpenSoulResponseError(
          response.status,
          (await response.text()).slice(0, 2_000),
        );
      }
      const result = (await response.json()) as T;
      this.logger?.info(
        {
          eventType: "adapter.opensoul.completed",
          method,
          path,
          statusCode: response.status,
          durationMs: Date.now() - startedAt,
        },
        "OpenSoul request completed",
      );
      return result;
    } catch (error) {
      if (!(error instanceof OpenSoulResponseError)) {
        this.logger?.error(
          {
            err: normalizeError(error),
            eventType: "adapter.opensoul.failed",
            method,
            path,
            durationMs: Date.now() - startedAt,
          },
          "OpenSoul request failed",
        );
      }
      throw error;
    }
  }
}
