export type Json =
  | Record<string, unknown>
  | Record<string, unknown>[]
  | string
  | number
  | boolean
  | null;

export class ApiError extends Error {
  status: number;
  details: unknown;

  constructor(status: number, message: string, details: unknown = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

const viteEnv =
  (import.meta as ImportMeta & { env?: { VITE_API_BASE_URL?: string } }).env ??
  {};
const API_BASE_URL = (viteEnv.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function buildApiUrl(path: string): string {
  if (!path) return API_BASE_URL;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  const response = await fetch(buildApiUrl(path), {
    credentials: "include",
    ...init,
    headers,
  });

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const payload: unknown = isJson
    ? ((await response.json()) as unknown)
    : await response.text();

  if (!response.ok) {
    const message =
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      typeof payload.error === "string"
        ? payload.error
        : "request_failed";
    throw new ApiError(response.status, message, payload);
  }

  return payload as T;
}
