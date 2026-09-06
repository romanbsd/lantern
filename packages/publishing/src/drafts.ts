import diff from "microdiff";
import {
  PayloadDraftActionRequestSchema,
  PayloadDraftContentSchema,
  PayloadDraftMutationInputSchema,
  type PayloadContentDraft,
  type PayloadDraftActionRequest,
  type PayloadDraftDiffEntry,
  type PayloadDraftMutationInput,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";

export class PayloadDraftStateError extends Error {
  override readonly name = "PayloadDraftStateError";
}

export function payloadDraftDocumentKey(
  applicationId: string,
  assetId: string,
  locale: string,
): string {
  return `${applicationId}:${assetId}:${locale}`;
}

export function payloadDraftContentSha256(content: unknown): string {
  return canonicalSha256(PayloadDraftContentSchema.parse(content));
}

export function buildPayloadDraftActionRequest(input: {
  applicationId: string;
  applicationSlug: string;
  mutation: PayloadDraftMutationInput;
  current: PayloadContentDraft | null;
}): PayloadDraftActionRequest {
  const mutation = PayloadDraftMutationInputSchema.parse(input.mutation);
  const locale =
    mutation.operation === "archive"
      ? mutation.locale
      : mutation.content.locale;
  const documentKey = payloadDraftDocumentKey(
    input.applicationId,
    mutation.assetId,
    locale,
  );
  const current = input.current;

  if (mutation.operation === "create") {
    if (current) {
      throw new PayloadDraftStateError(
        "A Payload content draft already exists for this asset and locale",
      );
    }
  } else {
    if (!current || current.status === "archived") {
      throw new PayloadDraftStateError(
        "An active Payload content draft is required for this operation",
      );
    }
    if (
      current.applicationId !== input.applicationId ||
      current.assetId !== mutation.assetId ||
      current.locale !== locale ||
      current.documentKey !== documentKey
    ) {
      throw new PayloadDraftStateError(
        "Payload content draft scope does not match the requested application",
      );
    }
    if (current.remoteRevision !== mutation.expectedRemoteRevision) {
      throw new PayloadDraftStateError(
        "Payload content draft remote revision is stale",
      );
    }
  }

  const targetContent =
    mutation.operation === "archive" ? current?.content : mutation.content;
  if (!targetContent) {
    throw new PayloadDraftStateError("Payload content draft has no content");
  }
  const before = current
    ? { status: current.status, content: current.content }
    : { status: "missing", content: null };
  const after = {
    status: mutation.operation === "archive" ? "archived" : "draft",
    content: targetContent,
    ...(mutation.operation === "archive" ? { reason: mutation.reason } : {}),
  };
  const previewDiff = diff(before, after).map(toDiffEntry);
  return PayloadDraftActionRequestSchema.parse({
    applicationId: input.applicationId,
    applicationSlug: input.applicationSlug,
    documentKey,
    mutation,
    targetContentSha256: payloadDraftContentSha256(targetContent),
    previewDiff,
  });
}

function toDiffEntry(value: {
  type: "CREATE" | "REMOVE" | "CHANGE";
  path: (string | number)[];
  value?: unknown;
  oldValue?: unknown;
}): PayloadDraftDiffEntry {
  return {
    type: value.type,
    path: value.path,
    ...(value.value !== undefined ? { value: value.value as never } : {}),
    ...(value.oldValue !== undefined
      ? { oldValue: value.oldValue as never }
      : {}),
  };
}
