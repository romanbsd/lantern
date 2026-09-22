import { createHash } from "node:crypto";
import {
  MastodonClient,
  MastodonError,
  type MastodonNotification,
} from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type CollectionCursor,
  type Evidence,
  type IntegrationConnection,
  type Provenance,
  type Run,
} from "@lantern/company-model";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  MastodonMentionCollectionInputSchema,
  MastodonMentionEvidenceContentSchema,
  MastodonMentionPageSchema,
  SOCIAL_LISTENING_MASTODON_MENTION_SOURCE,
  mastodonAdapterRevision,
  mastodonMentionCollectionCapability,
  mastodonNotificationsReadScope,
  mastodonProvider,
  parseMastodonAccountIdentity,
  type MastodonMentionPage,
  type MastodonMentionSensorItem,
} from "@lantern/contracts";
import { normalizeMentionText } from "@lantern/core";
import {
  canonicalSha256,
  PostgresIntegrationConnectionStore,
  PostgresSocialListeningStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type SocialListeningMentionState,
  type SocialListeningStore as SocialListeningStoreContract,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

type MastodonMentionsClientLike = Pick<
  MastodonClient,
  "listMentionNotifications" | "verifyCredentials"
>;

type SocialListeningStore = Pick<
  SocialListeningStoreContract,
  | "getCursor"
  | "recordMention"
  | "recordCollectionSuccess"
  | "recordCollectionFailure"
  | "getMentionState"
>;

type MastodonMentionCollectionInput = ReturnType<
  typeof MastodonMentionCollectionInputSchema.parse
>;

export function createMastodonMentionCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  store: SocialListeningStore;
  environment: NodeJS.ProcessEnv;
  createClient(host: string, accessToken: string): MastodonMentionsClientLike;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = MastodonMentionCollectionInputSchema.parse(run.input);
    const connection = await dependencies.connections.get(
      run.applicationId,
      input.connectionId,
    );
    assertUsableConnection(connection, run.applicationId, input);
    const identity = parseMastodonAccountIdentity(connection.accountIdentity);
    let secret: string;
    try {
      secret = resolveSecret(dependencies.environment, {
        name: connection.secretRef,
      }).reveal();
    } catch (error) {
      if (error instanceof SecretResolutionError)
        throw new NonRetryableAgentError(
          "Mastodon access token cannot be resolved",
          { cause: error },
        );
      throw error;
    }
    const client = dependencies.createClient(identity.host, secret);
    const stream = `social_listening.mastodon_mentions.${connection.id}`;
    const previous = await dependencies.store.getCursor(
      run.applicationId,
      mastodonProvider,
      stream,
    );
    const attemptedAt = now();
    const sinceId = extractSinceId(previous);
    let pageCursor: string | null = null;
    let newestObservedId: string | null = null;
    const seenCursors = new Set<string>();
    const seenItems = new Map<string, string>();
    let pageCount = 0;
    let itemCount = 0;
    let changedCount = 0;
    let skippedCount = 0;
    let watermark = previous?.watermarkAt ?? null;
    try {
      // Re-verify the bound account on every run (not only at connection
      // health-check time): a token can be rotated onto a different account
      // without the connection record changing, and this is the only signal
      // that would catch it before mentions are attributed to the wrong
      // account.
      const account = await client.verifyCredentials();
      if (account.id !== identity.accountId)
        throw new NonRetryableAgentError(
          "Mastodon connection no longer matches the verified account",
        );
      for (; pageCount < input.pageLimit; pageCount += 1) {
        if (pageCursor && seenCursors.has(pageCursor))
          throw new NonRetryableAgentError(
            "Mastodon mention pagination cursor repeated",
          );
        if (pageCursor) seenCursors.add(pageCursor);
        const raw = await client.listMentionNotifications(
          pageCursor
            ? { limit: input.pageSize, maxId: pageCursor }
            : { limit: input.pageSize, minId: sinceId },
        );
        const page = buildPage(connection.accountIdentity, raw);
        const firstItem = page.items[0];
        if (pageCount === 0 && firstItem)
          newestObservedId = firstItem.notificationId;
        for (const item of page.items) {
          itemCount += 1;
          if (itemCount > input.itemLimit)
            throw new NonRetryableAgentError(
              "Mastodon mention item limit exceeded",
            );
          const externalKeySha256 = sha256(
            `mastodon\n${connection.accountIdentity}\n${item.notificationId}`,
          );
          const sourceUpdatedAt = item.deleted
            ? await deletionSourceUpdatedAt(
                dependencies.store,
                run.applicationId,
                externalKeySha256,
                attemptedAt,
              )
            : (item.editedAt ?? item.createdAt);
          const itemIdentity = `${externalKeySha256}:${sourceUpdatedAt}`;
          const fingerprint = canonicalSha256(item);
          const duplicate = seenItems.get(itemIdentity);
          if (duplicate && duplicate !== fingerprint)
            throw new NonRetryableAgentError(
              "Mastodon mention pages returned conflicting item versions",
            );
          if (duplicate) continue;
          seenItems.set(itemIdentity, fingerprint);
          // Only public posts are accepted evidence; unlisted/private/direct
          // mentions (and anything with an unrecognized visibility) are
          // rejected without ever being persisted.
          if (!item.deleted && item.visibility !== "public") {
            skippedCount += 1;
            continue;
          }
          const state = mentionState(
            run,
            input,
            connection,
            stream,
            page,
            item,
            externalKeySha256,
            sourceUpdatedAt,
            attemptedAt,
          );
          const stored = await dependencies.store.recordMention(state);
          if (stored === "created" || stored === "updated") changedCount += 1;
          if (!watermark || state.sourceUpdatedAt > watermark)
            watermark = state.sourceUpdatedAt;
        }
        pageCursor = page.nextCursor;
        if (!pageCursor) {
          pageCount += 1;
          break;
        }
      }
      // Only advance the watermark once the walk has drained back down to
      // it (pageCursor null): a run truncated by pageLimit must keep the old
      // sinceId so the next run resumes from the same floor via `min_id`
      // instead of skipping the undrained backlog forever.
      const finalSinceId = pageCursor ? sinceId : (newestObservedId ?? sinceId);
      const checkpoint = await dependencies.store.recordCollectionSuccess(
        successCursor(
          previous,
          run,
          stream,
          finalSinceId,
          watermark,
          attemptedAt,
          input.freshnessHours,
        ),
      );
      await progress({
        stage: "social_listening_mentions_recorded",
        stream,
        pageCount,
        itemCount,
        changedCount,
        skippedCount,
        cursorVersion: checkpoint.version,
        truncated: pageCursor !== null,
      });
      return {
        stream,
        pageCount,
        itemCount,
        changedCount,
        skippedCount,
        cursorVersion: checkpoint.version,
        truncated: pageCursor !== null,
      };
    } catch (error) {
      await dependencies.store.recordCollectionFailure(
        failureCursor(previous, run, stream, attemptedAt, error),
      );
      dependencies.logger?.warn(
        {
          eventType: "social_listening.mastodon_mentions_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          errorCode: mapMastodonErrorCode(error),
        },
        "Mastodon mention collection failed",
      );
      if (error instanceof NonRetryableAgentError) throw error;
      if (error instanceof MastodonError && !error.retryable)
        throw new NonRetryableAgentError(error.message, { cause: error });
      throw error;
    }
  };
}

export function registerMastodonMentionCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  logger: LanternLogger,
): void {
  runtime.register(
    mastodonMentionCollectionCapability,
    createMastodonMentionCollectionHandler({
      connections: new PostgresIntegrationConnectionStore(database.sql),
      store: new PostgresSocialListeningStore(database.sql),
      environment,
      createClient: (host, accessToken) =>
        new MastodonClient(host, accessToken, { timeoutMs }),
      logger: logger.child({ component: "mastodon-mention-collection" }),
    }),
  );
}

/**
 * Notifications are page-validated (untrusted provider content) into the
 * MastodonMentionPage contract before any item is touched.
 * `notificationId` (not the underlying status id) is the durable identity
 * key: Mastodon's notifications poll has no delete signal, so a later page
 * returning this same notificationId with `status: null` is the
 * data-supported deletion tombstone.
 */
function buildPage(
  accountIdentity: string,
  raw: {
    notifications: readonly MastodonNotification[];
    nextMaxId: string | null;
  },
): MastodonMentionPage {
  const items = raw.notifications
    .filter((notification) => notification.type === "mention")
    .map(toSensorItem);
  return MastodonMentionPageSchema.parse({
    provider: mastodonProvider,
    accountIdentity,
    items,
    nextCursor: raw.nextMaxId,
    responseSha256: canonicalSha256(raw.notifications),
  });
}

const mentionVisibilities = new Set([
  "public",
  "unlisted",
  "private",
  "direct",
]);

function toSensorItem(
  notification: MastodonNotification,
): MastodonMentionSensorItem {
  if (!notification.status) {
    return {
      notificationId: notification.id,
      statusId: null,
      inReplyToId: null,
      visibility: null,
      sourceUrl: null,
      authorHandle: null,
      authorAccountId: null,
      text: null,
      createdAt: notification.created_at,
      editedAt: null,
      deleted: true,
    };
  }
  const status = notification.status;
  const visibility = mentionVisibilities.has(status.visibility)
    ? (status.visibility as MastodonMentionSensorItem["visibility"])
    : null;
  return {
    notificationId: notification.id,
    statusId: status.id,
    inReplyToId: status.in_reply_to_id ?? null,
    visibility,
    sourceUrl: status.url ?? status.uri,
    authorHandle: status.account.acct,
    authorAccountId: status.account.id,
    text: status.content,
    createdAt: status.created_at,
    editedAt: status.edited_at ?? null,
    deleted: false,
  };
}

function mentionState(
  run: Run,
  input: MastodonMentionCollectionInput,
  connection: IntegrationConnection,
  stream: string,
  page: MastodonMentionPage,
  item: MastodonMentionSensorItem,
  externalKeySha256: string,
  sourceUpdatedAt: string,
  attemptedAt: Date,
): SocialListeningMentionState {
  const normalized =
    !item.deleted && item.text !== null
      ? normalizeMentionText(item.text, input.sensitiveTerms)
      : null;
  const content = MastodonMentionEvidenceContentSchema.parse({
    kind: "social_listening_mention",
    schemaVersion: "1.0.0",
    provider: mastodonProvider,
    externalKeySha256,
    lifecycle: item.deleted ? "deleted" : "active",
    visibility: item.deleted ? null : item.visibility,
    sourceUrl: item.deleted ? null : item.sourceUrl,
    remoteId: item.deleted ? null : item.statusId,
    threadId: item.deleted ? null : item.inReplyToId,
    authorHandle: item.deleted ? null : item.authorHandle,
    text: item.deleted ? null : (normalized?.text ?? null),
    escalation: normalized?.escalation ?? {
      crisis: false,
      privacy: false,
      security: false,
    },
    untrusted: true,
  });
  const evidenceId = deterministicUuid(
    `social-listening:mastodon:${run.applicationId}:${externalKeySha256}:${sourceUpdatedAt}:${canonicalSha256(content)}`,
  );
  const provenance: readonly Provenance[] = [
    {
      kind: "upstream",
      source: "mastodon:notifications.list",
      observedAt: attemptedAt.toISOString(),
      contentSha256: page.responseSha256,
      revision: mastodonAdapterRevision,
    },
  ];
  const evidence = parseCompanyDefinition<Evidence>("Evidence", {
    id: evidenceId,
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: attemptedAt.toISOString(),
    createdBy: { kind: "service", id: "social-listening-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance,
    source: SOCIAL_LISTENING_MASTODON_MENTION_SOURCE,
    observedAt: item.createdAt,
    content,
    contentSha256: canonicalSha256(content),
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
  return {
    companyId: run.companyId,
    applicationId: run.applicationId,
    provider: mastodonProvider,
    connectionId: connection.id,
    externalKeySha256,
    evidence,
    lifecycle: content.lifecycle,
    sourceUpdatedAt,
    seenAt: attemptedAt.toISOString(),
  };
}

function assertUsableConnection(
  connection: IntegrationConnection | null,
  applicationId: string,
  input: MastodonMentionCollectionInput,
): asserts connection is IntegrationConnection & { secretRef: string } {
  if (!connection)
    throw new NonRetryableAgentError(
      "Mastodon mention connection was not found",
    );
  if (
    connection.scope !== "application" ||
    connection.applicationId !== applicationId
  )
    throw new NonRetryableAgentError(
      "Mastodon mention connection must belong to the selected application",
    );
  if (
    connection.provider !== mastodonProvider ||
    connection.accountIdentity !== input.expectedAccountIdentity
  )
    throw new NonRetryableAgentError(
      "Mastodon mention connection identity does not match the request",
    );
  if (
    !connection.enabled ||
    !connection.capabilities.includes(mastodonMentionCollectionCapability)
  )
    throw new NonRetryableAgentError(
      "Mastodon mention collection is not granted by the connection",
    );
  if (!connection.grantedScopes.includes(mastodonNotificationsReadScope))
    throw new NonRetryableAgentError(
      "Mastodon connection lacks its notifications read scope",
    );
  if (!connection.secretRef)
    throw new NonRetryableAgentError(
      "Mastodon connection lacks its access-token secret reference",
    );
}

/**
 * A deletion tombstone has no provider-supplied timestamp. Reusing the
 * already-recorded deletion's timestamp (rather than minting a fresh
 * `attemptedAt` on every re-observation) keeps the tombstone idempotent: a
 * retried or backlog-truncated run that re-observes the same deleted
 * notification lands on the store's "unchanged" branch instead of writing a
 * new evidence record every time. Only the first active-to-deleted
 * transition uses `attemptedAt`, since that is the only point a new,
 * strictly-later timestamp is actually required.
 */
async function deletionSourceUpdatedAt(
  store: SocialListeningStore,
  applicationId: string,
  externalKeySha256: string,
  attemptedAt: Date,
): Promise<string> {
  const existing = await store.getMentionState(
    applicationId,
    mastodonProvider,
    externalKeySha256,
  );
  return existing?.lifecycle === "deleted"
    ? existing.sourceUpdatedAt
    : attemptedAt.toISOString();
}

function extractSinceId(cursor: CollectionCursor | null): string | null {
  if (!cursor) return null;
  const value = cursor.cursor as { sinceId?: unknown };
  return typeof value.sinceId === "string" ? value.sinceId : null;
}

function successCursor(
  previous: CollectionCursor | null,
  run: Run,
  stream: string,
  sinceId: string | null,
  watermarkAt: string | null,
  now: Date,
  freshnessHours: number,
): CollectionCursor {
  const state = { sinceId };
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `collection-cursor:${run.applicationId}:${mastodonProvider}:${stream}`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? now.toISOString(),
    createdBy: { kind: "service", id: "social-listening-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance: [],
    provider: mastodonProvider,
    stream,
    cursor: state,
    cursorSha256: canonicalSha256(state),
    watermarkAt,
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: now.toISOString(),
    freshUntil: new Date(
      now.getTime() + freshnessHours * 3_600_000,
    ).toISOString(),
    status: "healthy",
    errorCode: null,
    errorMessage: null,
    updatedAt: now.toISOString(),
    version: (previous?.version ?? 0) + 1,
  });
}

function failureCursor(
  previous: CollectionCursor | null,
  run: Run,
  stream: string,
  now: Date,
  error: unknown,
): CollectionCursor {
  const state = previous?.cursor ?? { sinceId: null };
  return parseCompanyDefinition<CollectionCursor>("CollectionCursor", {
    id:
      previous?.id ??
      deterministicUuid(
        `collection-cursor:${run.applicationId}:${mastodonProvider}:${stream}`,
      ),
    type: "collection_cursor",
    schemaVersion: "1.0.0",
    companyId: run.companyId,
    applicationId: run.applicationId,
    createdAt: previous?.createdAt ?? now.toISOString(),
    createdBy: { kind: "service", id: "social-listening-collector" },
    traceId: run.traceId,
    causationId: run.id,
    correlationId: run.correlationId,
    provenance: [],
    provider: mastodonProvider,
    stream,
    cursor: state,
    cursorSha256: canonicalSha256(state),
    watermarkAt: previous?.watermarkAt ?? null,
    lastAttemptAt: now.toISOString(),
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    freshUntil: previous?.freshUntil ?? null,
    status: "failed",
    errorCode: mapMastodonErrorCode(error),
    errorMessage:
      error instanceof Error
        ? error.message.slice(0, 1_000)
        : "Unknown Mastodon mention collection failure",
    updatedAt: now.toISOString(),
    version: (previous?.version ?? 0) + 1,
  });
}

/** Distinguishes authorization failure, rate limit, timeout, malformed
 * response, and provider outage so operators can tell them apart in the
 * cursor's errorCode without parsing free-text error messages. */
function mapMastodonErrorCode(error: unknown): string {
  if (error instanceof DOMException && error.name === "TimeoutError")
    return "timeout";
  if (error instanceof MastodonError) {
    switch (error.kind) {
      case "authentication":
      case "authorization_scope":
        return "authorization_failure";
      case "rate_limit":
        return "rate_limited";
      case "integrity":
        return "malformed_response";
      case "network":
      case "dns":
      case "unreachable":
      case "outage":
        return "provider_outage";
    }
  }
  return "collection_failed";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
