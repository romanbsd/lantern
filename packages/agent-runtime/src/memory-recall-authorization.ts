import { randomUUID } from "node:crypto";
import type { MemoryRecallIntent } from "@lantern/memory";

export function lanternInternalUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (
    [env.LANTERN_INTERNAL_URL, env.LANTERN_PUBLIC_URL]
      .map((value) => value?.trim())
      .find((value) => value) ?? "http://127.0.0.1:3210"
  );
}

export async function recallFollowUpMemory(input: {
  lanternUrl: string;
  sessionId: string;
  text?: string | undefined;
  intent?: MemoryRecallIntent | undefined;
  limit?: number | undefined;
  fromIds?: readonly string[] | undefined;
  requestId?: string | undefined;
  fetch?: typeof fetch;
}): Promise<{ recallEventId: string; memories: unknown[] }> {
  return postInternalMemory({
    lanternUrl: input.lanternUrl,
    sessionId: input.sessionId,
    path: "recall",
    tool: "memory_recall",
    body: {
      requestId: input.requestId ?? randomUUID(),
      ...(input.text ? { text: input.text } : {}),
      ...(input.intent ? { intent: input.intent } : {}),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.fromIds?.length ? { fromIds: input.fromIds } : {}),
    },
    ...(input.fetch ? { fetch: input.fetch } : {}),
  });
}

export async function rememberFollowUpMemory(input: {
  lanternUrl: string;
  sessionId: string;
  content: string;
  memoryClass:
    "episodic" | "semantic" | "procedural" | "decision" | "directive";
  confidence: number;
  evidenceIds: readonly string[];
  fetch?: typeof fetch;
}): Promise<{ memory: { id: string } }> {
  return postInternalMemory({
    lanternUrl: input.lanternUrl,
    sessionId: input.sessionId,
    path: "remember",
    tool: "memory_remember",
    body: {
      content: input.content,
      memoryClass: input.memoryClass,
      confidence: input.confidence,
      evidenceIds: input.evidenceIds,
    },
    ...(input.fetch ? { fetch: input.fetch } : {}),
  });
}

async function postInternalMemory<T>(input: {
  lanternUrl: string;
  sessionId: string;
  path: "recall" | "remember";
  tool: string;
  body: unknown;
  fetch?: typeof fetch;
}): Promise<T> {
  const base = input.lanternUrl.replace(/\/+$/, "");
  const response = await (input.fetch ?? fetch)(
    `${base}/internal/memory/${input.path}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-eve-session-id": input.sessionId,
      },
      body: JSON.stringify(input.body),
    },
  );
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    const suffix = detail.trim() ? `: ${detail.trim().slice(0, 200)}` : "";
    throw new Error(
      `${input.tool} failed: ${String(response.status)}${suffix}`,
    );
  }
  return (await response.json()) as T;
}
