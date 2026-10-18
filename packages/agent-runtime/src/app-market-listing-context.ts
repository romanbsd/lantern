import type { Evidence } from "@lantern/company-model";
import {
  ContentLocaleSchema,
  StoreListingSnapshotIdSchema,
  StoreListingSnapshotSchema,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import {
  MODEL_EVIDENCE_BATCH_LIMIT,
  StoreListingNotFoundError,
  canonicalSha256,
  type PostgresEvidenceStore,
  type StoreListingStore,
} from "@lantern/db";
import { NonRetryableAgentError } from "./execution-error.js";

const DAY_MS = 86_400_000;

export type AppMarketListingContextStores = {
  listings: Pick<StoreListingStore, "requireSnapshot" | "latestSnapshot">;
  evidence: Pick<PostgresEvidenceStore, "getManyForModel">;
};

export type AppMarketListingBaseline = {
  snapshot: StoreListingSnapshot;
  locale: string;
  evidence: readonly Evidence[];
  freshnessExpiresAt: string;
  fingerprint: string;
};

export async function loadAppMarketListingBaseline(input: {
  stores: AppMarketListingContextStores | undefined;
  applicationId: string;
  companyId: string;
  appleAppId: string | undefined;
  snapshotId: string;
  locale: string;
  freshnessDays: number;
  now: Date;
}): Promise<AppMarketListingBaseline> {
  const { stores } = input;
  if (!stores)
    throw new NonRetryableAgentError(
      "Listing-bound market collection is unavailable",
    );
  if (!input.appleAppId)
    throw new NonRetryableAgentError(
      "Listing-bound market collection requires a configured Apple app id",
    );

  const snapshotId = StoreListingSnapshotIdSchema.parse(input.snapshotId);
  const locale = ContentLocaleSchema.parse(input.locale);
  let rawSnapshot: unknown;
  try {
    rawSnapshot = await stores.listings.requireSnapshot(
      input.applicationId,
      snapshotId,
    );
  } catch (error) {
    if (error instanceof StoreListingNotFoundError) {
      throw new NonRetryableAgentError(
        "Selected Apple listing snapshot is unavailable for this application",
        { cause: error },
      );
    }
    throw error;
  }
  const parsedSnapshot = StoreListingSnapshotSchema.safeParse(rawSnapshot);
  if (!parsedSnapshot.success) {
    throw new NonRetryableAgentError(
      "Selected Apple listing snapshot is invalid",
      { cause: parsedSnapshot.error },
    );
  }
  const snapshot = parsedSnapshot.data;
  if (
    snapshot.id !== snapshotId ||
    snapshot.applicationId !== input.applicationId ||
    snapshot.platform !== "apple_app_store" ||
    snapshot.externalAppId !== input.appleAppId
  ) {
    throw new NonRetryableAgentError(
      "Selected Apple listing snapshot does not match the configured application",
    );
  }
  const localization = snapshot.content.localizations.find(
    (item) => item.locale === locale,
  );
  if (!localization) {
    throw new NonRetryableAgentError(
      "Selected Apple listing snapshot has no localization for the requested locale",
    );
  }
  const collectedAt = Date.parse(snapshot.collectedAt);
  const nowMs = input.now.getTime();
  const freshnessExpiresAt = new Date(
    collectedAt + input.freshnessDays * DAY_MS,
  ).toISOString();
  if (collectedAt > nowMs || Date.parse(freshnessExpiresAt) <= nowMs) {
    throw new NonRetryableAgentError(
      "Selected Apple listing snapshot is outside the requested freshness window",
    );
  }

  const selectedLatest = await stores.listings.latestSnapshot(
    input.applicationId,
    "apple_app_store",
    input.appleAppId,
  );
  const parsedLatest = StoreListingSnapshotSchema.safeParse(selectedLatest);
  if (
    !parsedLatest.success ||
    parsedLatest.data.applicationId !== input.applicationId ||
    parsedLatest.data.platform !== "apple_app_store" ||
    parsedLatest.data.externalAppId !== input.appleAppId ||
    parsedLatest.data.id !== snapshot.id ||
    parsedLatest.data.revisionSha256 !== snapshot.revisionSha256 ||
    parsedLatest.data.version !== snapshot.version
  ) {
    throw new NonRetryableAgentError(
      "Selected Apple listing snapshot is no longer the latest version",
      { cause: parsedLatest.success ? undefined : parsedLatest.error },
    );
  }

  const evidenceIds = [...new Set(snapshot.evidenceIds)];
  if (
    evidenceIds.length !== snapshot.evidenceIds.length ||
    evidenceIds.length > MODEL_EVIDENCE_BATCH_LIMIT
  ) {
    throw new NonRetryableAgentError(
      "Selected Apple listing snapshot has an unsupported evidence set",
    );
  }
  const evidence = await stores.evidence.getManyForModel(
    input.applicationId,
    evidenceIds,
  );
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  if (
    evidence.length !== evidenceIds.length ||
    evidenceById.size !== evidenceIds.length ||
    evidenceIds.some((id) => !evidenceById.has(id))
  ) {
    throw new NonRetryableAgentError(
      "Selected Apple listing evidence is missing or inaccessible",
    );
  }
  for (const item of evidence) {
    const observedAt = Date.parse(item.observedAt);
    const expiresAt = item.expiresAt ? Date.parse(item.expiresAt) : null;
    if (
      item.companyId !== input.companyId ||
      item.applicationId !== input.applicationId ||
      (item.sensitivity !== "public" && item.sensitivity !== "internal") ||
      !Number.isFinite(observedAt) ||
      observedAt > nowMs ||
      (expiresAt !== null &&
        (!Number.isFinite(expiresAt) || expiresAt <= nowMs))
    ) {
      throw new NonRetryableAgentError(
        "Selected Apple listing evidence is outside the permitted scope or freshness window",
      );
    }
  }
  const orderedEvidence = [...evidence].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
  const fingerprint = canonicalSha256({
    snapshot,
    evidence: orderedEvidence,
  });
  return {
    snapshot,
    locale,
    evidence: orderedEvidence,
    freshnessExpiresAt,
    fingerprint,
  };
}
