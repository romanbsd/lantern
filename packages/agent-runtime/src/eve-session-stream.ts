import type { SessionStreamEvent } from "eve/client";
import type { EveStreamEvent } from "./eve-host.js";
import { NonRetryableAgentError } from "./execution-error.js";

export class EveStreamProtocolError extends NonRetryableAgentError {
  override readonly name = "EveStreamProtocolError";
}

// Bindings store an opaque integer cursor, not an event count. Reserve space for
// each fact in an atomic source line, so reconnecting mid-commit cannot skip facts.
const FACTS_PER_LINE = 1_024;
const MAX_CURSOR = 2_147_483_647;

export function eveSourceCursor(cursor: number): {
  line: number;
  offset: number;
} {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > MAX_CURSOR)
    throw new EveStreamProtocolError("Invalid Eve source cursor");
  return {
    line: Math.floor(cursor / FACTS_PER_LINE),
    offset: cursor % FACTS_PER_LINE,
  };
}

/** Normalize provider facts at the transport seam; the host consumes Lantern's lifecycle vocabulary. */
export async function* normalizeEveSessionStream(
  source: AsyncIterable<SessionStreamEvent>,
  resumeCursor = 0,
): AsyncGenerator<EveStreamEvent> {
  const resume = eveSourceCursor(resumeCursor);
  const models = new Map<string, string>();
  let boundary: EveStreamEvent["boundary"];
  for await (const event of source) {
    const { line, index } = event.meta.position;
    if (
      !Number.isSafeInteger(line) ||
      line < 0 ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= FACTS_PER_LINE ||
      (index === FACTS_PER_LINE - 1 && event.meta.endOfLine === false)
    )
      throw new EveStreamProtocolError("Unsupported Eve source position");
    const normalized = normalizeFact(event, models);
    if (event.type === "turn.paused") boundary = "input";
    if (event.type === "delivery.settled")
      boundary = event.data.outcome === "awaiting-input" ? "input" : "settled";
    if (event.type === "session.ended") boundary = "settled";
    if (line < resume.line || (line === resume.line && index < resume.offset)) {
      if (event.meta.endOfLine !== false) boundary = undefined;
      continue;
    }
    const endOfLine = event.meta.endOfLine !== false;
    if (
      endOfLine &&
      event.meta.next !== undefined &&
      (!Number.isSafeInteger(event.meta.next) || event.meta.next <= line)
    )
      throw new EveStreamProtocolError("Invalid Eve source coverage");
    const cursor = endOfLine
      ? (event.meta.next ?? line + 1) * FACTS_PER_LINE
      : line * FACTS_PER_LINE + index + 1;
    eveSourceCursor(cursor);
    if (cursor <= resumeCursor) continue;
    yield {
      ...normalized,
      cursor,
      endOfLine,
      ...(endOfLine && boundary ? { boundary } : {}),
    };
    if (endOfLine) boundary = undefined;
  }
}

function normalizeFact(
  event: SessionStreamEvent,
  models: Map<string, string>,
): EveStreamEvent {
  const turn = event.scope?.turnId;
  const wrap = (
    type: string,
    data: Record<string, unknown> = {},
  ): EveStreamEvent => ({
    type,
    data: { ...data, ...(turn ? { turnId: turn } : {}) },
  });
  switch (event.type) {
    case "turn.started":
      return wrap("turn.started", { ...event.data });
    case "model.started":
      models.set(event.data.runId, event.data.modelId);
      return wrap("step.started", { modelId: event.data.modelId });
    case "usage.recorded": {
      const owner = event.data.owner;
      const modelId =
        owner && "runId" in owner ? models.get(owner.runId) : undefined;
      return wrap("step.completed", {
        usage: event.data.usage,
        modelId: modelId ?? "unknown",
      });
    }
    case "content.completed":
      if (event.data.phase !== "reply" || event.data.interrupted)
        return wrap("provider.content_observed");
      if (event.data.kind === "result") {
        if (event.data.value === undefined)
          throw new EveStreamProtocolError(
            "Eve result requires unavailable referenced content",
          );
        return wrap("result.completed", { result: event.data.value });
      }
      return event.data.kind === "text" && typeof event.data.value === "string"
        ? wrap("message.completed", { message: event.data.value })
        : wrap("provider.content_observed");
    case "call.requested": {
      const capability = event.data.capability;
      if (capability.kind !== "tool" && capability.kind !== "agent")
        return wrap("provider.call_observed");
      const name =
        capability.name === "unifapi_public_data"
          ? "unifapi.public_data"
          : capability.name;
      return wrap("actions.requested", {
        actions: [{ kind: "tool-call", toolName: name }],
      });
    }
    case "interaction.opened":
      return wrap("input.requested", {
        requests: [
          {
            ...event.data.request,
            requestId: event.data.interactionId,
            interactionId: event.data.interactionId,
          },
        ],
      });
    case "interaction.settled":
      return wrap("input.resolved", {
        resolutions: [{ requestId: event.data.interactionId }],
      });
    case "turn.paused":
      return wrap("provider.turn_paused");
    case "turn.settled":
      if (event.data.outcome === "cancelled") return wrap("turn.cancelled");
      if (event.data.outcome === "failed")
        return wrap("turn.failed", {
          code: event.data.error?.code ?? "EVE_TURN_FAILED",
          message: event.data.error?.message ?? "Eve turn failed",
        });
      return wrap("provider.turn_settled");
    case "delivery.settled":
      return event.data.outcome === "failed" || event.data.outcome === "refused"
        ? wrap("provider.delivery_failed", {
            code: "EVE_DELIVERY_FAILED",
            message: "Eve delivery failed or was refused",
          })
        : wrap("provider.delivery_settled");
    case "session.ended":
      return event.data.outcome === "completed"
        ? wrap("provider.session_ended")
        : wrap("provider.session_failed", {
            code: event.data.error?.code ?? "EVE_SESSION_ENDED",
            message:
              event.data.error?.message ??
              "Eve session ended without completion",
          });
    default:
      return wrap("provider.fact_observed");
  }
}
