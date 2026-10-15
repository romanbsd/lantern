"use client";
import { useRef } from "react";
import { z } from "zod";
import {
  Ga4CollectionInputSchema,
  ga4CollectionCapability,
  SearchConsoleCollectionInputSchema,
  searchConsoleCollectionCapability,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type QueueCommand = Extract<
  PayloadOperatorCommand,
  { type: "ga4_collection.queue" | "search_console_collection.queue" }
>;
type Status =
  { kind: "idle" | "loading" } | { kind: "success" | "error"; message: string };
const Ack = z.object({
  result: z.object({
    id: z.uuid(),
    applicationId: z.string(),
    capability: z.string(),
    input: z.unknown(),
  }),
});

/** In-session logical operation. Never replace an unresolved request with changed intent. */
export function useCollectionSubmission(setStatus: (status: Status) => void) {
  const flight = useRef(false);
  const retained = useRef<{
    fingerprint: string;
    command: QueueCommand;
  } | null>(null);
  return async (intent: Omit<QueueCommand, "requestId">): Promise<boolean> => {
    if (flight.current) return false;
    try {
      const normalized =
        intent.type === "ga4_collection.queue"
          ? {
              ...intent,
              type: "ga4_collection.queue" as const,
              input: Ga4CollectionInputSchema.parse(intent.input),
            }
          : {
              ...intent,
              type: "search_console_collection.queue" as const,
              input: SearchConsoleCollectionInputSchema.parse(intent.input),
            };
      const fingerprint = JSON.stringify(normalized);
      if (retained.current && retained.current.fingerprint !== fingerprint) {
        setStatus({
          kind: "error",
          message:
            "An earlier collection is unresolved. Restore its original settings and retry the same request; do not queue a replacement.",
        });
        return false;
      }
      retained.current ??= {
        fingerprint,
        command: { ...normalized, requestId: crypto.randomUUID() },
      };
      const command = retained.current.command;
      flight.current = true;
      setStatus({ kind: "loading" });
      const response = await submitLanternCommand(command);
      if (!response.ok) throw new Error("Collection not acknowledged");
      const { result } = Ack.parse(await response.json());
      const input =
        command.type === "ga4_collection.queue"
          ? Ga4CollectionInputSchema.parse(result.input)
          : SearchConsoleCollectionInputSchema.parse(result.input);
      if (
        result.applicationId !== command.applicationId ||
        result.capability !==
          (command.type === "ga4_collection.queue"
            ? ga4CollectionCapability
            : searchConsoleCollectionCapability) ||
        // Both values have fixed schema key order and normalized arrays, not raw JSONB order.
        JSON.stringify(input) !== JSON.stringify(command.input)
      )
        throw new Error("Collection acknowledgement identity mismatch");
      retained.current = null;
      setStatus({
        kind: "success",
        message: `Collection request acknowledged: run ${result.id}. Queuing is not a completed measurement.`,
      });
      return true;
    } catch {
      // Explicit UI uncertainty replaces the exception; no success or new logical request is inferred.
      setStatus({
        kind: "error",
        message: retained.current
          ? `Collection outcome not confirmed (request ${retained.current.command.requestId}). Retry with the same settings to recover the same request; do not reload or queue a replacement.`
          : "Invalid collection settings; no request sent.",
      });
      return false;
    } finally {
      flight.current = false;
    }
  };
}
