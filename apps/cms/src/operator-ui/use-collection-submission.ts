"use client";
import { useRef } from "react";
import { z } from "zod";
import {
  Ga4CollectionInputSchema,
  ga4CollectionCapability,
  SearchConsoleCollectionInputSchema,
  searchConsoleCollectionCapability,
  GooglePlayListingCollectionInputSchema,
  googlePlayListingCollectionCapability,
  AppleStoreListingCollectionInputSchema,
  appleStoreListingCollectionCapability,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

type QueueCommand = Extract<
  PayloadOperatorCommand,
  {
    type:
      | "ga4_collection.queue"
      | "search_console_collection.queue"
      | "google_play_listing_collection.queue"
      | "apple_store_listing_collection.queue";
  }
>;
const capabilities = {
  "ga4_collection.queue": ga4CollectionCapability,
  "search_console_collection.queue": searchConsoleCollectionCapability,
  "google_play_listing_collection.queue": googlePlayListingCollectionCapability,
  "apple_store_listing_collection.queue": appleStoreListingCollectionCapability,
} as const;

function normalizeIntent(intent: {
  type: QueueCommand["type"];
  applicationId: QueueCommand["applicationId"];
  input: unknown;
}) {
  const base = { applicationId: intent.applicationId };
  switch (intent.type) {
    case "ga4_collection.queue":
      return {
        ...base,
        type: intent.type,
        input: Ga4CollectionInputSchema.parse(intent.input),
      };
    case "search_console_collection.queue":
      return {
        ...base,
        type: intent.type,
        input: SearchConsoleCollectionInputSchema.parse(intent.input),
      };
    case "google_play_listing_collection.queue":
      return {
        ...base,
        type: intent.type,
        input: GooglePlayListingCollectionInputSchema.parse(intent.input),
      };
    case "apple_store_listing_collection.queue":
      return {
        ...base,
        type: intent.type,
        input: AppleStoreListingCollectionInputSchema.parse(intent.input),
      };
  }
}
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
    let rejectedStatus: number | null = null;
    try {
      const normalized = normalizeIntent(intent);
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
      if (!response.ok) {
        rejectedStatus = response.status;
        throw new Error("Collection not acknowledged");
      }
      const { result } = Ack.parse(await response.json());
      const { input } = normalizeIntent({ ...command, input: result.input });
      if (
        result.applicationId !== command.applicationId ||
        result.capability !== capabilities[command.type] ||
        // Both values have fixed schema key order and normalized arrays, not raw JSONB order.
        JSON.stringify(input) !== JSON.stringify(command.input)
      )
        throw new Error("Collection acknowledgement identity mismatch");
      retained.current = null;
      setStatus({
        kind: "success",
        message: `Collection request acknowledged: run ${result.id}. Queuing is not a completed measurement or listing capture.`,
      });
      return true;
    } catch {
      // Explicit UI uncertainty replaces the exception; no success or new logical request is inferred.
      setStatus({
        kind: "error",
        message: retained.current
          ? `Collection outcome not confirmed (request ${retained.current.command.requestId}).${rejectedStatus === null ? "" : ` Server returned HTTP ${String(rejectedStatus)}; inspect the binding and Runs.`} Retry with the same settings to recover the same request; do not reload or queue a replacement.`
          : "Invalid collection settings; no request sent.",
      });
      return false;
    } finally {
      flight.current = false;
    }
  };
}
