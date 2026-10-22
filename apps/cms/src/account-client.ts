export type AccountWorkspace = {
  companyId: string;
  name: string;
  createdAt: string;
};

export type AccountApplication = {
  id: string;
  name: string;
  slug: string;
  status: "draft" | "active" | "paused" | "retired";
  productSummary: string;
  createdAt: string;
  updatedAt: string;
};

export type CreateAccountApplicationInput = {
  requestId: string;
  name: string;
  productSummary: string;
};
export function accountActivityPath(applicationId: string): string {
  return `/api/account/applications/${encodeURIComponent(applicationId)}/activity`;
}
export function accountUsagePath(applicationId: string): string {
  return `/api/account/usage?applicationId=${encodeURIComponent(applicationId)}`;
}
export function accountResearchPath(applicationId: string): string {
  return `/api/account/applications/${encodeURIComponent(applicationId)}/research`;
}
export function accountRunPath(applicationId: string, runId: string): string {
  return `/api/account/applications/${encodeURIComponent(applicationId)}/runs/${encodeURIComponent(runId)}`;
}
export function accountRunCancelPath(
  applicationId: string,
  runId: string,
): string {
  return `${accountRunPath(applicationId, runId)}/cancel`;
}

export async function accountRequest(
  path: string,
  method: "GET" | "POST" | "PATCH" = "GET",
  body?: unknown,
): Promise<{ ok: boolean; status: number; value?: unknown }> {
  const response = await fetch(path, {
    method,
    credentials: "include",
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    value = undefined;
  }
  return {
    ok: response.ok,
    status: response.status,
    ...(value === undefined ? {} : { value }),
  };
}

export async function authRequest(
  path: string,
  body?: unknown,
): Promise<boolean> {
  const response = await fetch(`/api/auth/${path}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "include",
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  if (path === "get-session") {
    if (!response.ok) return false;
    try {
      return (await response.json()) !== null;
    } catch {
      return false;
    }
  }
  return response.ok;
}
