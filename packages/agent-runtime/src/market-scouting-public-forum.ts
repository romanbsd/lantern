import { createHash } from "node:crypto";
import {
  discoverForumThreads,
  FirepandaSearchError,
  ForumSourceReadError,
  publicForumSourceAuthority,
  readForumThread,
  resolvePublicForumSourceAuthority,
  searchWithFirepanda,
  type ForumSourceReaderDependencies,
} from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
} from "@lantern/company-model";
import type {
  MarketScoutingSourceExecutionResult,
  MarketScoutingSourceExecutor,
  MarketScoutingSourceAuthority,
} from "./market-scouting.js";
import {
  publicDiscussionEvidenceSource,
  PublicDiscussionEvidenceContentSchema,
  publicForumProvider,
  publicForumReadScope,
  marketScoutingCapability,
  type MarketScoutingSourcePolicy,
} from "@lantern/contracts";
import {
  canonicalSha256,
  deterministicUuid,
  redactCustomerText,
} from "@lantern/core";
import type {
  IntegrationConnectionStore,
  SocialListeningStore,
} from "@lantern/db";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import type { ApplicationExecutionState } from "./application-execution-state.js";

export type PublicForumAuthorityDependencies = {
  connections: Pick<IntegrationConnectionStore, "get">;
  applicationCompanyId(applicationId: string): Promise<string | null>;
};

export function createPublicForumMarketScoutingSourceAuthority(
  dependencies: PublicForumAuthorityDependencies,
): MarketScoutingSourceAuthority {
  return {
    resolve: async ({ applicationId, source }) => {
      const resolved = await resolvePublicForumBinding(
        dependencies,
        applicationId,
        source,
      );
      return {
        readiness: resolved.readiness,
        authorityRevision: resolved.authorityRevision,
        reason: resolved.reason,
      };
    },
  };
}

export function createPublicForumMarketScoutingSourceExecutor(dependencies: {
  authority: PublicForumAuthorityDependencies;
  firepandaCommand?: string;
  firepandaLightpandaCommand?: string;
  firepandaTimeoutMs?: number;
  isCurrentPolicy(input: {
    applicationId: string;
    companyId: string;
    policyRevision: number;
    policyDigest: string;
  }): Promise<boolean>;
  socialListening: Pick<
    SocialListeningStore,
    "getMentionEvidenceState" | "recordMention"
  >;
  loadApplication(
    applicationId: string,
  ): Promise<ApplicationExecutionState | null>;
  isStopped(): Promise<boolean>;
  logger: LanternLogger;
  readerDependencies?: ForumSourceReaderDependencies;
  now?: () => Date;
}): MarketScoutingSourceExecutor {
  return {
    executeSource: async (
      input,
    ): Promise<MarketScoutingSourceExecutionResult> => {
      const attemptedAt = (dependencies.now ?? (() => new Date()))();
      const blank = (
        outcome: MarketScoutingSourceExecutionResult["outcome"],
        errorCode: string | null = null,
        errorSummary: string | null = null,
      ): MarketScoutingSourceExecutionResult => ({
        outcome,
        coverage: "none",
        searchCount: 0,
        pageReadCount: 0,
        candidateCount: 0,
        duplicateCount: 0,
        costStatus: "confirmed",
        costMicros: "0",
        sourceRevision: publicForumSourceAuthority.revision,
        lastAttemptAt: attemptedAt.toISOString(),
        lastSuccessAt: null,
        latestSourceAt: null,
        evidenceIds: [],
        errorCode,
        errorSummary,
      });
      if (input.source.provider !== publicForumProvider)
        return blank(
          "blocked",
          "provider_unsupported",
          "Source provider is unsupported",
        );
      if (
        input.source.maxPageReads < 1 ||
        input.source.maxCandidates < 1 ||
        input.remaining.pageReads < 1 ||
        input.remaining.candidates < 1
      )
        return blank(
          "blocked",
          "source_limits_exhausted",
          "No source page-read and candidate allowance remains",
        );
      const isSignalAborted = () => input.signal.aborted;
      if (isSignalAborted())
        return blank(
          "not_attempted",
          "cancelled_before_read",
          "Run cancelled before source read",
        );

      const application = await dependencies.loadApplication(
        input.applicationId,
      );
      if (
        application?.id !== input.applicationId ||
        application.companyId !== input.companyId
      ) {
        return blank(
          "blocked",
          "application_scope_mismatch",
          "Source application scope could not be verified",
        );
      }
      const sensitiveTerms =
        application.configuration.contentReviewPolicy.claimSensitivePhrases;
      let binding = await resolvePublicForumBinding(
        dependencies.authority,
        input.applicationId,
        input.source,
      );
      if (binding.readiness !== "ready" || !binding.authority) {
        return blank(
          "blocked",
          binding.errorCode ?? "source_access_needed",
          binding.reason ?? "Public forum source authority is unavailable",
        );
      }
      const [discoveryUrl] = binding.authority.discoveryUrls;
      if (!discoveryUrl)
        return blank(
          "blocked",
          "source_discovery_url_missing",
          "Reviewed public forum discovery URL is unavailable",
        );
      const originalAuthorityRevision = binding.authorityRevision;
      const searchDiscovery = input.source.maxSearches > 0;
      if (searchDiscovery && !input.remaining.searches)
        return blank(
          "blocked",
          "search_budget_exhausted",
          "No approved Firepanda search allowance remains",
        );
      if (
        searchDiscovery &&
        (!dependencies.firepandaCommand ||
          !dependencies.firepandaLightpandaCommand)
      )
        return blank(
          "blocked",
          "firepanda_unavailable",
          "Configured Firepanda search is unavailable",
        );
      const currentPolicyChecker = (
        dependencies as {
          isCurrentPolicy?: typeof dependencies.isCurrentPolicy;
        }
      ).isCurrentPolicy;
      if (typeof currentPolicyChecker !== "function")
        return blank(
          "blocked",
          "policy_recheck_unavailable",
          "Current source policy cannot be rechecked before search",
        );
      const refreshReadAuthorization = async () => {
        const currentApplication = await dependencies.loadApplication(
          input.applicationId,
        );
        if (
          isSignalAborted() ||
          currentApplication?.id !== input.applicationId ||
          currentApplication.companyId !== input.companyId ||
          currentApplication.status !== "active" ||
          !currentApplication.controls.externalActionsEnabled ||
          (await dependencies.isStopped()) ||
          !(await currentPolicyChecker({
            applicationId: input.applicationId,
            companyId: input.companyId,
            policyRevision: input.policyRevision,
            policyDigest: input.policyDigest,
          }))
        ) {
          return null;
        }
        binding = await resolvePublicForumBinding(
          dependencies.authority,
          input.applicationId,
          input.source,
        );
        if (
          binding.readiness !== "ready" ||
          !binding.authority ||
          !binding.connection ||
          binding.authorityRevision !== originalAuthorityRevision
        ) {
          return null;
        }
        return {
          authority: binding.authority,
          connection: binding.connection,
        };
      };

      const makeReaderSource = (
        authority: NonNullable<typeof binding.authority>,
        query: string,
      ) => ({
        applicationId: input.applicationId,
        sourceId: authority.sourceId,
        allowedHost: authority.allowedHost,
        accessStatus: "public" as const,
        termsStatus: authority.termsStatus,
        robotsStatus: authority.robotsStatus,
        sourceRevision: authority.sourceRevision,
        sourceAuthoritySha256: authority.sourceAuthoritySha256,
        query,
        discoveryUrls: authority.discoveryUrls,
        threadPathPrefix: authority.threadPathPrefix,
        allowedPathPrefixes: authority.allowedPathPrefixes,
      });
      const readOptions = {
        ...(dependencies.readerDependencies
          ? { dependencies: dependencies.readerDependencies }
          : {}),
      };
      let searchCount = 0;
      let pageReadCount = searchDiscovery ? 0 : 1;
      let lastSuccessAt: string | null = null;
      let partialFailure = false;
      let lastFailureCode: string | null = null;
      let lastFailureSummary: string | null = null;
      let latestCoverage: MarketScoutingSourceExecutionResult["coverage"] =
        "none";
      let duplicateCount = 0;
      let persistedCount = 0;
      const evidenceIds: string[] = [];
      type Candidate = {
        item: {
          title: string;
          excerpt: string;
          threadUrl: string;
          provenance: { contentSha256: string; retrievedAt: string };
        };
        query: string;
      };
      let candidates: Candidate[] = [];
      if (searchDiscovery) {
        const firepandaCommand = dependencies.firepandaCommand;
        const firepandaLightpandaCommand =
          dependencies.firepandaLightpandaCommand;
        if (!firepandaCommand || !firepandaLightpandaCommand)
          return blank(
            "blocked",
            "firepanda_unavailable",
            "Configured Firepanda search is unavailable",
          );
        const seenTopics = new Set<string>();
        const searchLimit = Math.min(
          input.source.maxSearches,
          input.remaining.searches,
          input.source.queries.length,
        );
        for (const query of input.source.queries.slice(0, searchLimit)) {
          if (isSignalAborted()) {
            partialFailure = searchCount > 0;
            break;
          }
          const beforeSearch = await refreshReadAuthorization();
          if (!beforeSearch) {
            if (searchCount === 0)
              return blank(
                "blocked",
                "source_controls_changed",
                "Current source policy or controls stopped search",
              );
            partialFailure = true;
            break;
          }
          searchCount += 1;
          try {
            const rows = await searchWithFirepanda({
              command: firepandaCommand,
              lightpandaCommand: firepandaLightpandaCommand,
              query: makeSiteScopedSearchQuery(
                beforeSearch.authority.allowedHost,
                query,
              ),
              limit: Math.min(20, input.remaining.candidates),
              timeoutMs: dependencies.firepandaTimeoutMs ?? 15_000,
              signal: input.signal,
            });
            const afterSearch = await refreshReadAuthorization();
            if (!afterSearch) {
              partialFailure = true;
              break;
            }
            lastSuccessAt = (
              dependencies.now ?? (() => new Date())
            )().toISOString();
            for (const row of rows) {
              const validated = validateSearchThreadUrl(
                row.url,
                beforeSearch.authority.allowedHost,
                beforeSearch.authority.threadPathPrefix,
              );
              if (!validated) continue;
              const topicId = validated.pathname
                .slice(beforeSearch.authority.threadPathPrefix.length)
                .split("/", 1)[0];
              if (!topicId) continue;
              if (seenTopics.has(topicId)) {
                duplicateCount += 1;
                continue;
              }
              seenTopics.add(topicId);
              const matchingQuery = findMatchingQuery(
                `${row.title} ${row.description}`,
                [query],
              );
              if (!matchingQuery) continue;
              candidates.push({
                item: {
                  title: row.title,
                  excerpt: row.description,
                  threadUrl: validated.href,
                  provenance: {
                    contentSha256: canonicalSha256({
                      title: row.title,
                      description: row.description,
                    }),
                    retrievedAt: (
                      dependencies.now ?? (() => new Date())
                    )().toISOString(),
                  },
                },
                query: matchingQuery,
              });
            }
          } catch (error) {
            partialFailure = true;
            const errorCode =
              error instanceof FirepandaSearchError
                ? error.code
                : "transport_failed";
            lastFailureCode = errorCode;
            lastFailureSummary = "Bounded Firepanda search did not complete";
            dependencies.logger.warn(
              {
                eventType: "market_scouting.public_forum.search_failed",
                applicationId: input.applicationId,
                companyId: input.companyId,
                runId: input.runId,
                sourceId: input.source.sourceId,
                errorCode,
                err: normalizeError(error),
              },
              "Bounded Firepanda public forum search failed",
            );
          }
        }
      } else {
        const categoryReadAuthorization = await refreshReadAuthorization();
        if (!categoryReadAuthorization)
          return blank(
            "blocked",
            "source_controls_changed",
            "Current source connection or application controls stopped discovery",
          );
        try {
          const discovered = await discoverForumThreads({
            source: makeReaderSource(
              categoryReadAuthorization.authority,
              "category discovery; configured terms filtered locally",
            ),
            discoveryUrl,
            ...readOptions,
          });
          if (!(await refreshReadAuthorization()))
            return blank(
              "blocked",
              "source_controls_changed",
              "Source controls changed during category discovery",
            );
          lastSuccessAt = (
            dependencies.now ?? (() => new Date())
          )().toISOString();
          candidates = discovered
            .slice(
              0,
              Math.min(input.source.maxCandidates, input.remaining.candidates),
            )
            .flatMap((item) => {
              const matchingQuery = findMatchingQuery(
                `${item.title} ${item.excerpt}`,
                input.source.queries,
              );
              return matchingQuery ? [{ item, query: matchingQuery }] : [];
            });
        } catch (error) {
          if (!(error instanceof ForumSourceReadError)) throw error;
          dependencies.logger.warn(
            {
              eventType: "market_scouting.public_forum.discovery_failed",
              applicationId: input.applicationId,
              companyId: input.companyId,
              runId: input.runId,
              sourceId: input.source.sourceId,
              errorCode: forumReadErrorCode(error),
            },
            "Bounded public forum discovery failed",
          );
          return {
            ...blank(
              "failed",
              forumReadErrorCode(error),
              forumReadErrorSummary(error),
            ),
            pageReadCount,
            lastSuccessAt: null,
          };
        }
      }
      candidates = candidates.slice(
        0,
        Math.min(
          input.source.maxCandidates,
          input.remaining.candidates,
          ...(searchDiscovery
            ? [input.source.maxPageReads, input.remaining.pageReads]
            : []),
        ),
      );
      for (const candidate of candidates) {
        if (isSignalAborted()) {
          partialFailure = true;
          break;
        }
        const fresh = await refreshReadAuthorization();
        if (!fresh) {
          partialFailure = true;
          break;
        }
        const currentAuthority = fresh.authority;
        let currentConnection: IntegrationConnection;
        const currentSource = makeReaderSource(
          currentAuthority,
          discoveryEvidenceQuery(searchDiscovery, candidate.query),
        );
        const title = redactCustomerText(
          candidate.item.title,
          sensitiveTerms,
        ).text.slice(0, 300);
        let excerpt =
          redactCustomerText(candidate.item.excerpt, sensitiveTerms).text.slice(
            0,
            500,
          ) || title;
        let coverage: "discovered_snippet" | "original_thread" | "partial" =
          "discovered_snippet";
        let sourceContentSha256 = canonicalSha256({
          title: candidate.item.title,
          snippetDigest: candidate.item.provenance.contentSha256,
        });
        let capturedAt = candidate.item.provenance.retrievedAt;
        let suppressActiveFallback = false;
        if (
          pageReadCount <
          Math.min(input.source.maxPageReads, input.remaining.pageReads)
        ) {
          pageReadCount += 1;
          try {
            const thread = await readForumThread({
              source: currentSource,
              threadUrl: candidate.item.threadUrl,
              ...readOptions,
            });
            const redacted = redactCustomerText(
              thread.text,
              sensitiveTerms,
            ).text;
            if (redacted) {
              excerpt = redacted;
              coverage = thread.provenance.coverage;
              sourceContentSha256 = thread.provenance.contentSha256;
              capturedAt = thread.provenance.retrievedAt;
            }
            lastSuccessAt = (
              dependencies.now ?? (() => new Date())
            )().toISOString();
            const afterRead = await refreshReadAuthorization();
            if (!afterRead) {
              partialFailure = true;
              lastFailureCode = "source_controls_changed";
              lastFailureSummary =
                "Source policy or controls changed during original page read";
              break;
            }
          } catch (error) {
            if (!(error instanceof ForumSourceReadError)) throw error;
            const afterReadFailure = await refreshReadAuthorization();
            if (!afterReadFailure) {
              partialFailure = true;
              lastFailureCode = "source_controls_changed";
              lastFailureSummary =
                "Source policy or controls changed during original page read";
              break;
            }
            const known =
              await dependencies.socialListening.getMentionEvidenceState(
                input.applicationId,
                publicForumProvider,
                externalKeySha256(
                  input.applicationId,
                  candidate.item.threadUrl,
                ),
              );
            const beforeTombstone = await refreshReadAuthorization();
            if (!beforeTombstone) {
              partialFailure = true;
              lastFailureCode = "source_controls_changed";
              lastFailureSummary =
                "Source policy or controls changed before tombstone persistence";
              break;
            }
            if ([404, 410].includes(error.statusCode ?? 0)) {
              suppressActiveFallback = true;
            }
            if (suppressActiveFallback && known?.lifecycle === "active") {
              const deleted = buildPublicDiscussionEvidence({
                applicationId: input.applicationId,
                companyId: input.companyId,
                runId: input.runId,
                sourceId: input.source.sourceId,
                sourceUrl: candidate.item.threadUrl,
                query: discoveryEvidenceQuery(searchDiscovery, candidate.query),
                title: null,
                excerpt: null,
                sourceRevision: currentAuthority.sourceRevision,
                sourceAuthoritySha256: currentAuthority.sourceAuthoritySha256,
                sourceContentSha256: canonicalSha256({
                  statusCode: error.statusCode,
                }),
                capturedAt: (
                  dependencies.now ?? (() => new Date())
                )().toISOString(),
                sourceTime: null,
                coverage: "partial",
                lifecycle: "deleted",
                externalKeySha256: externalKeySha256(
                  input.applicationId,
                  candidate.item.threadUrl,
                ),
                normalizedContentSha256: normalizedContentSha256({
                  sourceUrl: candidate.item.threadUrl,
                  lifecycle: "deleted",
                }),
              });
              const beforeTombstoneWrite = await refreshReadAuthorization();
              if (!beforeTombstoneWrite) {
                partialFailure = true;
                lastFailureCode = "source_controls_changed";
                lastFailureSummary =
                  "Source policy or controls changed before tombstone persistence";
                break;
              }
              currentConnection = beforeTombstoneWrite.connection;
              const tombstoneOutcome =
                await dependencies.socialListening.recordMention(
                  toMentionState(input, currentConnection, deleted),
                );
              if (
                tombstoneOutcome === "created" ||
                tombstoneOutcome === "updated"
              )
                persistedCount += 1;
            }
            partialFailure = true;
            dependencies.logger.warn(
              {
                eventType: "market_scouting.public_forum.thread_read_failed",
                applicationId: input.applicationId,
                companyId: input.companyId,
                runId: input.runId,
                sourceId: input.source.sourceId,
                actor: {
                  kind: "service",
                  id: "market-scouting-public-forum",
                },
                errorCode: forumReadErrorCode(error),
                err: normalizeError(error),
              },
              "Bounded public forum topic read failed",
            );
          }
        }
        if (suppressActiveFallback) {
          latestCoverage = mergeCoverage(latestCoverage, "partial");
          continue;
        }
        const normalizedDigest = normalizedContentSha256({
          sourceUrl: candidate.item.threadUrl,
          title,
          excerpt,
          coverage,
          lifecycle: "active",
        });
        const evidence = buildPublicDiscussionEvidence({
          applicationId: input.applicationId,
          companyId: input.companyId,
          runId: input.runId,
          sourceId: input.source.sourceId,
          sourceUrl: candidate.item.threadUrl,
          query: discoveryEvidenceQuery(searchDiscovery, candidate.query),
          title,
          excerpt,
          sourceRevision: currentAuthority.sourceRevision,
          sourceAuthoritySha256: currentAuthority.sourceAuthoritySha256,
          sourceContentSha256,
          capturedAt,
          sourceTime: null,
          coverage,
          lifecycle: "active",
          externalKeySha256: externalKeySha256(
            input.applicationId,
            candidate.item.threadUrl,
          ),
          normalizedContentSha256: normalizedDigest,
        });
        const beforeEvidenceWrite = await refreshReadAuthorization();
        if (!beforeEvidenceWrite) {
          partialFailure = true;
          lastFailureCode = "source_controls_changed";
          lastFailureSummary =
            "Source policy or controls changed before evidence persistence";
          break;
        }
        currentConnection = beforeEvidenceWrite.connection;
        const outcome = await dependencies.socialListening.recordMention(
          toMentionState(input, currentConnection, evidence),
        );
        if (outcome === "created" || outcome === "updated") {
          persistedCount += 1;
          evidenceIds.push(evidence.id);
        }
        if (outcome === "unchanged") duplicateCount += 1;
        if (outcome === "stale") partialFailure = true;
        latestCoverage = mergeCoverage(latestCoverage, coverage);
      }

      const candidateCount = candidates.length;
      const outcome = partialFailure
        ? persistedCount > 0 || duplicateCount > 0
          ? "partial"
          : "failed"
        : candidateCount === 0
          ? "empty"
          : "succeeded";
      return {
        outcome,
        coverage: latestCoverage,
        searchCount,
        pageReadCount,
        candidateCount,
        duplicateCount,
        costStatus: "confirmed",
        costMicros: "0",
        sourceRevision: publicForumSourceAuthority.revision,
        lastAttemptAt: attemptedAt.toISOString(),
        lastSuccessAt,
        latestSourceAt: null,
        evidenceIds,
        errorCode: partialFailure
          ? (lastFailureCode ?? "source_partially_read")
          : null,
        errorSummary: partialFailure
          ? (lastFailureSummary ??
            "Some bounded topic reads failed or became stale")
          : null,
      };
    },
  };
}

async function resolvePublicForumBinding(
  dependencies: PublicForumAuthorityDependencies,
  applicationId: string,
  source: MarketScoutingSourcePolicy,
): Promise<{
  readiness: "ready" | "access_needed" | "unsupported";
  authorityRevision: string | null;
  reason: string | null;
  errorCode?: string;
  authority?: Extract<
    ReturnType<typeof resolvePublicForumSourceAuthority>,
    { status: "eligible" }
  >;
  connection?: IntegrationConnection;
}> {
  let connection: IntegrationConnection | null;
  let applicationCompanyId: string | null;
  try {
    [connection, applicationCompanyId] = await Promise.all([
      dependencies.connections.get(applicationId, source.connectionId),
      dependencies.applicationCompanyId(applicationId),
    ]);
  } catch {
    return {
      readiness: "access_needed",
      authorityRevision: null,
      reason: "Source connection could not be checked",
      errorCode: "connection_check_failed",
    };
  }
  if (!connection || !applicationCompanyId)
    return {
      readiness: "access_needed",
      authorityRevision: null,
      reason: "An application-scoped public forum connection is required",
      errorCode: "connection_missing",
    };
  if (
    connection.applicationId !== applicationId ||
    connection.companyId !== applicationCompanyId ||
    connection.scope !== "application" ||
    connection.provider !== publicForumProvider ||
    connection.manifestRevision !== publicForumSourceAuthority.revision ||
    connection.secretRef !== null ||
    !connection.enabled ||
    connection.health.status !== "healthy" ||
    !connection.capabilities.includes(marketScoutingCapability) ||
    !connection.grantedScopes.includes(publicForumReadScope)
  ) {
    return {
      readiness: "access_needed",
      authorityRevision: null,
      reason: "The credential-free public forum connection is not ready",
      errorCode: "connection_not_ready",
    };
  }
  const authority = resolvePublicForumSourceAuthority({
    source,
    connectionOrigin: connection.accountIdentity,
  });
  if (authority.status !== "eligible")
    return {
      readiness: "unsupported",
      authorityRevision: null,
      reason: "The source does not match the reviewed Permies authority",
      errorCode: authority.reason,
    };
  return {
    readiness: "ready",
    authorityRevision: `${authority.sourceRevision}:${authority.sourceAuthoritySha256}`,
    reason: null,
    authority,
    connection,
  };
}

function buildPublicDiscussionEvidence(input: {
  applicationId: string;
  companyId: string;
  runId: string;
  sourceId: string;
  sourceUrl: string;
  query: string;
  title: string | null;
  excerpt: string | null;
  sourceRevision: string;
  sourceAuthoritySha256: string;
  sourceContentSha256: string;
  capturedAt: string;
  sourceTime: string | null;
  coverage: "discovered_snippet" | "original_thread" | "partial";
  lifecycle: "active" | "deleted";
  externalKeySha256: string;
  normalizedContentSha256: string;
}): Evidence {
  const content = PublicDiscussionEvidenceContentSchema.parse({
    kind: "public_discussion",
    schemaVersion: "1.0.0",
    provider: publicForumProvider,
    sourceId: input.sourceId,
    externalKeySha256: input.externalKeySha256,
    sourceUrl: input.sourceUrl,
    query: input.query,
    title: input.title,
    excerpt: input.excerpt,
    sourceRevision: input.sourceRevision,
    sourceAuthoritySha256: input.sourceAuthoritySha256,
    sourceContentSha256: input.sourceContentSha256,
    normalizedContentSha256: input.normalizedContentSha256,
    capturedAt: input.capturedAt,
    sourceTime: input.sourceTime,
    coverage: input.coverage,
    lifecycle: input.lifecycle,
    untrusted: true,
  });
  const contentSha256 = canonicalSha256(content);
  return parseCompanyDefinition<Evidence>("Evidence", {
    id: deterministicUuid(
      `public-discussion:${input.applicationId}:${input.externalKeySha256}:${input.capturedAt}:${contentSha256}`,
    ),
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: input.companyId,
    applicationId: input.applicationId,
    createdAt: input.capturedAt,
    createdBy: { kind: "service", id: "market-scouting-public-forum" },
    traceId: input.runId,
    causationId: input.runId,
    correlationId: input.runId,
    provenance: [
      {
        kind: "upstream",
        source: "Permies public fungi forum",
        observedAt: input.capturedAt,
        contentSha256: input.sourceContentSha256,
        revision: input.sourceRevision,
      },
    ],
    source: publicDiscussionEvidenceSource,
    observedAt: input.capturedAt,
    content,
    contentSha256,
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  });
}

function toMentionState(
  input: {
    applicationId: string;
    companyId: string;
    runId: string;
  },
  connection: IntegrationConnection,
  evidence: Evidence,
) {
  const content = PublicDiscussionEvidenceContentSchema.parse(evidence.content);
  return {
    companyId: input.companyId,
    applicationId: input.applicationId,
    provider: publicForumProvider,
    connectionId: connection.id,
    externalKeySha256: content.externalKeySha256,
    evidence,
    lifecycle: content.lifecycle,
    sourceUpdatedAt: content.capturedAt,
    seenAt: content.capturedAt,
    normalizedContentSha256: content.normalizedContentSha256,
  };
}

function externalKeySha256(applicationId: string, sourceUrl: string): string {
  const topicId = /^\/t\/(\d+)(?:\/[^/]*)?$/.exec(
    new URL(sourceUrl).pathname,
  )?.[1];
  if (!topicId)
    throw new Error("Public forum topic URL has no stable topic id");
  return createHash("sha256")
    .update(`${applicationId}\0${publicForumProvider}\0/t/${topicId}`)
    .digest("hex");
}

function normalizedContentSha256(input: {
  sourceUrl: string;
  lifecycle: "active" | "deleted";
  title?: string;
  excerpt?: string;
  coverage?: "discovered_snippet" | "original_thread" | "partial";
}): string {
  return canonicalSha256({
    ...input,
    sourceUrl: canonicalTopicIdentity(input.sourceUrl),
  });
}

function canonicalTopicIdentity(sourceUrl: string): string {
  const topicId = /^\/t\/(\d+)(?:\/[^/]*)?$/.exec(
    new URL(sourceUrl).pathname,
  )?.[1];
  if (!topicId)
    throw new Error("Public forum topic URL has no stable topic id");
  return `/t/${topicId}`;
}

function findMatchingQuery(
  text: string,
  queries: readonly string[],
): string | null {
  const normalized = text.normalize("NFKC").toLocaleLowerCase();
  for (const query of queries) {
    const queryText = query.trim().normalize("NFKC").toLocaleLowerCase();
    if (queryText && normalized.includes(queryText)) return query;
  }
  for (const query of queries) {
    const tokens = query
      .normalize("NFKC")
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length >= 3);
    if (tokens.some((token) => normalized.includes(token))) return query;
  }
  return null;
}

function mergeCoverage(
  current: MarketScoutingSourceExecutionResult["coverage"],
  incoming: "discovered_snippet" | "original_thread" | "partial",
): MarketScoutingSourceExecutionResult["coverage"] {
  if (incoming === "partial" || current === "partial") return "partial";
  if (incoming === "original_thread" || current === "full") return "full";
  return "snippet";
}

function forumReadErrorCode(error: ForumSourceReadError): string {
  const statusCode = error.statusCode;
  if (error.reason === "http_status" && statusCode !== null)
    return `forum_http_${String(statusCode)}`;
  return `forum_${error.reason}`;
}

function forumReadErrorSummary(error: ForumSourceReadError): string {
  const statusCode = error.statusCode;
  if (error.reason === "http_status" && statusCode !== null)
    return `The public forum returned HTTP ${String(statusCode)}`;
  return `The bounded public forum read failed (${error.reason})`;
}

function makeSiteScopedSearchQuery(allowedHost: string, query: string): string {
  const characters: string[] = [];
  for (let index = 0; index < query.length; index++) {
    const character = query.charAt(index);
    const code = character.charCodeAt(0);
    characters.push(
      code <= 31 || (code >= 127 && code <= 159) || /["\\]/.test(character)
        ? " "
        : character,
    );
  }
  const safePhrase = characters
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return `site:${allowedHost} "${safePhrase}"`;
}

function discoveryEvidenceQuery(
  searchDiscovery: boolean,
  query: string,
): string {
  if (!searchDiscovery) return `local match: ${query}`.slice(0, 300);
  const labeled = `Firepanda search: ${query}`;
  return labeled.length <= 300 ? labeled : query;
}

function validateSearchThreadUrl(
  rawUrl: string,
  allowedHost: string,
  threadPathPrefix: string,
): URL | null {
  try {
    const url = new URL(rawUrl);
    if (
      url.protocol !== "https:" ||
      url.hostname.toLowerCase() !== allowedHost.toLowerCase() ||
      (url.port && url.port !== "443") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      /%(?:2f|5c|2e|25)/i.test(url.pathname) ||
      !url.pathname.startsWith(threadPathPrefix) ||
      !/^\d+(?:\/[^/]+)?\/?$/.test(url.pathname.slice(threadPathPrefix.length))
    )
      return null;
    return url;
  } catch {
    return null;
  }
}
