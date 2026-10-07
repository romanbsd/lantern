import {
  MastodonClient,
  MastodonError,
  type MastodonStatus,
} from "@lantern/adapters";
import { resolveSecret, SecretResolutionError } from "@lantern/config";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  SOCIAL_OFFICIAL_PUBLICATION_SOURCE,
  SocialPublicationActionRequestSchema,
  SocialPublicationEvidenceContentSchema,
  mastodonAdapterRevision,
  mastodonProvider,
  mastodonPublicationCapability,
  parseMastodonAccountIdentity,
  type MastodonPublicationResult,
} from "@lantern/contracts";
import {
  DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY,
  DEFAULT_SOCIAL_SCHEDULE_DRIFT_TOLERANCE_MS,
  evaluateSocialPublishFrequency,
  socialCodePointLength,
  socialConstraintPack,
  socialScheduleBeforeDeliverableDue,
  socialScheduleOutsideCampaignWindow,
  validateSocialPublicationBinding,
  mastodonConnectionAuthorized,
  type SocialPublishFrequencyPolicy,
} from "@lantern/core";
import { createMastodonAdmissionGate } from "./mastodon-admission.js";
import {
  PostgresCampaignStore,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  PostgresSocialExportStore,
  PostgresExternalActionAdmissionStore,
  SocialExportNotFoundError,
  canonicalSha256,
  type CampaignStore,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type SocialExportStore,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import { deterministicUuid } from "./deterministic-id.js";
import {
  ExternalActionExecutionError,
  type ExternalActionAdapter,
  type ExternalActionAdapterRegistry,
} from "./external-action-runtime.js";

type ApplicationExecutionState = {
  companyId: string;
  status: string;
  controls: {
    externalActionsEnabled: boolean;
    publishingEnabled: boolean;
  };
};

/** Narrow client surface the adapter needs; lets tests inject a fake without real fetch. */
export type MastodonClientLike = Pick<
  MastodonClient,
  "verifyCredentials" | "postStatus" | "recentStatuses"
>;

// ponytail: only the single-status shape is posted. Threaded revisions are
// rejected at the schema level (see SocialPublicationActionRequestSchema) —
// add reply-chaining when a second network or a real threading requirement
// shows up.
function statusTextFor(
  revision: Pick<
    ReturnType<typeof SocialPublicationActionRequestSchema.parse>["revision"],
    "copy" | "destination"
  >,
): string {
  // canonicalUrl (not the plain destination url) carries the UTM tags the
  // campaign is measured by — publishing the untracked url would silently
  // drop attribution for every click this status generates.
  const url = revision.destination?.canonicalUrl;
  return url ? `${revision.copy}\n\n${url}` : revision.copy;
}

// Mirrors Mastodon's own status-length counting (StatusLengthValidator in
// Mastodon's source): every URL counts as this fixed length toward the
// limit regardless of its real length, so long tracking/UTM URLs don't
// consume the budget disproportionately compared to what the server itself
// enforces.
const MASTODON_URL_PLACEHOLDER_LENGTH = 23;

// Mastodon's URL extractor excludes trailing punctuation (e.g. the `).` in
// `https://x.co).`) from the link itself, counting it as ordinary text
// instead of folding it into the fixed-length placeholder. Without this, a
// URL immediately followed by punctuation undercounts near the length limit
// and an approved post can still be rejected by the server with a 422.
// ponytail: doesn't handle balanced parens inside the URL path (Mastodon's
// own tokenizer keeps a trailing `)` if there's a matching `(` earlier in
// the URL); revisit if that shape shows up in real campaign copy.
const URL_TRAILING_PUNCTUATION = /[).,;:!?\]}'"]+$/;

function mastodonWeightedStatusLength(text: string): number {
  const urlMatches = [...text.matchAll(/https?:\/\/\S+/gi)];
  let trailingPunctuationLength = 0;
  for (const match of urlMatches) {
    const trailing = URL_TRAILING_PUNCTUATION.exec(match[0]);
    if (trailing) trailingPunctuationLength += trailing[0].length;
  }
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, "");
  return (
    socialCodePointLength(withoutUrls) +
    trailingPunctuationLength +
    urlMatches.length * MASTODON_URL_PLACEHOLDER_LENGTH
  );
}

// Exposed so proposal-time callers (see proposeSocialPublication in
// operator-command-service.ts) can reject an over-length package before
// approval, using the same rendered-length accounting execute() enforces
// below — package validation upstream (social-exports.ts) only checks
// revision.copy's raw length and has no notion of the destination URL's
// fixed weight, so a copy near the limit with a destination attached can
// otherwise be proposed and approved and only fail permanently at execution.
export function mastodonRenderedStatusLength(
  revision: Pick<
    ReturnType<typeof SocialPublicationActionRequestSchema.parse>["revision"],
    "copy" | "destination"
  >,
): number {
  return mastodonWeightedStatusLength(statusTextFor(revision));
}

// Mastodon HTML-escapes status content on the way back (e.g. `&` -> `&amp;`),
// so an ambiguous-outcome comparison against the original plaintext must
// decode entities or every status containing `&`, `<`, `>`, `"`, or `'` is
// wrongly treated as unreconciled and sent to manual review.
function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(amp|lt|gt|quot|apos|#39|#(\d+)|#x([0-9a-fA-F]+));/g,
    (match, name: string, dec: string | undefined, hex: string | undefined) => {
      if (dec !== undefined) return String.fromCodePoint(Number(dec));
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      switch (name) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
        case "#39":
          return "'";
        default:
          return match;
      }
    },
  );
}

// Mastodon renders URLs, mentions, hashtags, and custom emoji as adjacent
// inline elements (e.g. separate <span> nodes for "https://" and
// "example.com"), so stripping every tag to a space would insert whitespace
// that never appears in the submitted plaintext. Only line-break-producing
// tags (<br>, </p>) become whitespace; every other tag is dropped in place.
// Custom emoji (e.g. `:party:`) come back as `<img class="custom-emoji"
// alt=":party:">` with no text node, so the alt text is restored before
// stripping tags — otherwise a successful post never matches the submitted
// plaintext and is left outcome-unknown.
function normalizeStatusText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<img\b[^>]*\balt=["']([^"']*)["'][^>]*>/gi, "$1")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

// The text submitted to Mastodon is plain, not HTML: running it through
// normalizeStatusText's tag-stripping regex would treat literal
// angle-bracket content (e.g. a status containing "<launch>") as a tag and
// drop it, while Mastodon's returned content has already HTML-escaped that
// same text to "&lt;launch&gt;" (preserved correctly by normalizeStatusText
// via decodeHtmlEntities). Only whitespace needs normalizing here.
function normalizePlainStatusText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

// Tolerance for clock skew between this process and the Mastodon server
// clock stamping created_at on the candidate status, not a general lookback
// window: candidates are bounded to the current publish attempt's own start
// time (publishAt) so an unrelated status posted before this attempt began
// can never be mistaken for the outcome of this attempt.
const RECONCILIATION_CLOCK_SKEW_TOLERANCE_MS = 30 * 1_000;
const RECONCILIATION_TIMEOUT_MS = 15_000;

export function createSocialPublisherActionAdapter(dependencies: {
  /** Mandatory write-boundary check; previews and old receipts are not authority. */
  admitPublication(
    context: Parameters<ExternalActionAdapter["execute"]>[0],
    dispatchSequence: number,
    verifiedSecretRef: string,
  ): Promise<void>;
  connections: Pick<IntegrationConnectionStore, "get">;
  packages: Pick<SocialExportStore, "getRevision" | "listByCampaign">;
  campaigns: Pick<CampaignStore, "snapshot">;
  evidence: { record(evidence: Evidence): Promise<Evidence> };
  loadApplication(
    applicationId: string,
  ): Promise<ApplicationExecutionState | null>;
  loadSecret(reference: string): string;
  /**
   * Scoped by company + the real Mastodon account identity, not
   * application/connection: the same account can be bound to a connection on
   * more than one application within a company (integration uniqueness is
   * per-connection, not per real account), so scoping by application/
   * connection would let two applications publish to the same account
   * concurrently and each pass a frequency/unresolved-outcome check that
   * never saw the other's activity. Also scoped by companyId, not just
   * account identity: an unscoped, cross-tenant scan would let one company's
   * publications consume another, unrelated company's frequency allowance
   * (or block it indefinitely) purely because both configured a connection
   * with the same account identity string, which violates the
   * scope-every-query invariant.
   */
  loadRecentPublishTimestamps(
    companyId: string,
    accountIdentity: string,
    sinceIso: string,
  ): Promise<readonly string[]>;
  /**
   * "unresolved" when a prior publication on this account ended in an
   * unresolved (ambiguous) outcome that only an operator can reconcile, or
   * left an 'executing' row behind whose lease already expired (a crash
   * between claiming and reaching the account lock, so it's unknown whether
   * it published). "clear" otherwise — including another action for the same
   * account that is 'executing' with a still-live lease: this call only ever
   * runs after acquiring withPublicationLock, which already guarantees no
   * other worker can be concurrently inside its own critical section for
   * this account, so a live-lease sibling row is merely queued behind this
   * lock (or hasn't reached it yet), never a real conflict. excludeActionId
   * is the current action's own id, so an action never blocks on its own
   * execution row. Scoped by company + account identity (see
   * loadRecentPublishTimestamps) rather than application/connection, so it
   * also catches the same account shared across applications within a
   * company, without crossing company boundaries.
   */
  hasUnresolvedPublication(
    companyId: string,
    accountIdentity: string,
    excludeActionId: string,
  ): Promise<"clear" | "unresolved">;
  /**
   * Serializes the frequency check and publish for a single Mastodon account
   * (scoped within a company — see loadRecentPublishTimestamps) so two
   * workers claiming different approved actions against the same account —
   * even from different applications/connections in that company — cannot
   * both read the same "recent publishes" snapshot and both post, bypassing
   * the rate policy.
   */
  withPublicationLock<T>(
    companyId: string,
    accountIdentity: string,
    fn: () => Promise<T>,
  ): Promise<T>;
  createClient(host: string, accessToken: string): MastodonClientLike;
  policy?: SocialPublishFrequencyPolicy;
  scheduleDriftToleranceMs?: number;
  now?: () => Date;
}): ExternalActionAdapter {
  const now = dependencies.now ?? (() => new Date());
  const policy = dependencies.policy ?? DEFAULT_SOCIAL_PUBLISH_FREQUENCY_POLICY;
  const scheduleDriftToleranceMs =
    dependencies.scheduleDriftToleranceMs ??
    DEFAULT_SOCIAL_SCHEDULE_DRIFT_TOLERANCE_MS;

  // Re-run twice: once before acquiring the publication lock (fail fast on
  // an already-invalid request without waiting for the lock) and once again
  // immediately before publishing, since this action can queue behind
  // another connection holder for an arbitrary amount of time, during which
  // the application/connection kill switches or manifest revision can
  // change out from under the earlier snapshot.
  async function loadAuthorizedConnection(
    action: Parameters<ExternalActionAdapter["execute"]>[0]["action"],
    request: ReturnType<typeof SocialPublicationActionRequestSchema.parse>,
  ): Promise<IntegrationConnection & { secretRef: string }> {
    const [application, connection] = await Promise.all([
      dependencies.loadApplication(action.applicationId),
      dependencies.connections.get(action.applicationId, request.connectionId),
    ]);
    return requireExecutionAuthority(action, request, application, connection);
  }

  // Also re-run both before and after the lock: a newer package revision
  // can be created while this action waits behind another connection
  // holder, and the pinned-revision guard is only meaningful if it checks
  // authoritative current state right before the external write.
  async function loadRevisionBinding(
    action: Parameters<ExternalActionAdapter["execute"]>[0]["action"],
    request: ReturnType<typeof SocialPublicationActionRequestSchema.parse>,
  ): Promise<void> {
    let currentRevision: Awaited<
      ReturnType<typeof dependencies.packages.getRevision>
    >;
    let campaignPackages: Awaited<
      ReturnType<typeof dependencies.packages.listByCampaign>
    >;
    let campaignSnapshot: Awaited<
      ReturnType<typeof dependencies.campaigns.snapshot>
    >;
    try {
      [currentRevision, campaignPackages, campaignSnapshot] = await Promise.all(
        [
          dependencies.packages.getRevision(
            action.applicationId,
            request.packageId,
            request.revision.revision,
          ),
          dependencies.packages.listByCampaign(
            action.applicationId,
            request.revision.campaignId,
          ),
          dependencies.campaigns.snapshot(action.applicationId),
        ],
      );
    } catch (error) {
      if (error instanceof SocialExportNotFoundError) {
        throw permanent(
          "social_publication_package_unavailable",
          "Social export package or revision is no longer available",
        );
      }
      throw error;
    }
    const head = campaignPackages.find(
      (candidate) => candidate.id === request.packageId,
    );
    if (!head) {
      throw permanent(
        "social_publication_package_unavailable",
        "Social export package is no longer available",
      );
    }
    // A paused/completed/cancelled campaign or a deliverable revised since
    // this package was built must block publication even though the package
    // revision itself still hashes and numbers the same — the package
    // doesn't carry the campaign's own current status. Mirrors the
    // exportable-status check in validateSocialExportPackage
    // (packages/core/src/social-exports.ts): only draft/active campaigns may
    // still produce publications.
    const campaign = campaignSnapshot.campaigns.find(
      (candidate) => candidate.id === request.revision.campaignId,
    );
    if (
      !campaign ||
      (campaign.status !== "draft" && campaign.status !== "active")
    ) {
      throw permanent(
        "social_publication_campaign_unavailable",
        "Campaign is no longer available for publication",
      );
    }
    // The deliverable-version check below catches edits to the deliverable
    // itself, but a campaign edit (e.g. moving startsAt/endsAt) bumps only
    // campaign.version, not the deliverable's — without this, a package
    // built against one campaign window could still publish under a since-
    // revised one.
    if (campaign.version !== request.revision.campaignRevision) {
      throw permanent(
        "social_publication_stale_campaign",
        "Campaign has changed since this package was built",
      );
    }
    const deliverable = campaign.deliverables.find(
      (candidate) => candidate.id === request.revision.deliverableId,
    );
    if (deliverable?.version !== request.revision.deliverableRevision) {
      throw permanent(
        "social_publication_stale_deliverable",
        "Campaign deliverable has changed since this package was built",
      );
    }
    const executingAt = now().toISOString();
    const binding = validateSocialPublicationBinding({
      pinnedRevisionSha256: request.revisionSha256,
      currentRevisionSha256: currentRevision.sha256,
      pinnedRevisionNumber: request.revision.revision,
      latestRevisionNumber: head.revision,
      scheduledAt: request.scheduledAt,
      executingAt,
      scheduleDriftToleranceMs,
    });
    if (!binding.valid) {
      throw permanent(
        `social_publication_${binding.reason}`,
        `Social publication binding check failed: ${binding.reason}`,
      );
    }
    // validateSocialPublicationBinding's schedule-drift check only compares
    // executingAt against the pinned scheduledAt (or skips entirely when
    // scheduledAt is null) — it never checks the *current* campaign window
    // or deliverable due date. An action can also simply sit queued past the
    // window since it was approved with no campaign edit at all, so this
    // must be checked independently of the campaign-revision check above,
    // regardless of whether the action is scheduled or publish-now.
    if (
      socialScheduleOutsideCampaignWindow(executingAt, campaign) ||
      socialScheduleBeforeDeliverableDue(executingAt, deliverable)
    ) {
      throw permanent(
        "social_publication_outside_campaign_schedule",
        "Publication time is outside the campaign window or before the deliverable is due",
      );
    }
  }

  return {
    execute: async (executionContext) => {
      const { action, signal } = executionContext;
      let dispatchSequence = 0;
      const admit = async (verifiedSecretRef: string) => {
        await dependencies.admitPublication(
          executionContext,
          ++dispatchSequence,
          verifiedSecretRef,
        );
        if (signal.aborted)
          throw permanent(
            "social_publication_admission_aborted",
            "Publication aborted before provider dispatch",
          );
      };
      const parsed = SocialPublicationActionRequestSchema.safeParse(
        action.request,
      );
      if (
        !parsed.success ||
        canonicalSha256(parsed.data) !== action.requestSha256
      ) {
        throw permanent(
          "invalid_publication_request",
          "Publication request digest is invalid",
        );
      }
      const request = parsed.data;

      // Fail-fast pass: reject an already-invalid request without waiting
      // for the publication lock. The authoritative check happens again
      // inside the lock, immediately before publishing.
      await loadAuthorizedConnection(action, request);
      await loadRevisionBinding(action, request);

      const { host, accountId } = parseMastodonAccountIdentity(
        request.accountIdentity,
      );
      const statusText = statusTextFor(request.revision);
      // revision.copy alone was checked against the constraint pack's
      // maxPostLength at package-approval time, but statusText also appends
      // the destination URL (see statusTextFor) — an appended URL can push
      // the text actually sent to Mastodon past the limit even though the
      // copy in isolation was within it. Re-check the exact rendered text.
      const constraintPack = socialConstraintPack(
        request.revision.constraintPack.key,
        request.revision.constraintPack.revision,
      );
      if (!constraintPack) {
        throw permanent(
          "social_publication_constraint_pack_unknown",
          `Unknown constraint pack ${request.revision.constraintPack.key}@${String(request.revision.constraintPack.revision)}`,
        );
      }
      // A raw code-point count doesn't match what Mastodon actually enforces:
      // every URL counts as a fixed MASTODON_URL_PLACEHOLDER_LENGTH toward
      // the limit, not its literal length, so a long tracking URL doesn't
      // silently pass this check and then get rejected by the server with a
      // 422 after operator approval.
      // ponytail: constraintPack.maxPostLength (500 for mastodon_post) is a
      // static, versioned assumption, not the connected instance's live
      // configured limit (Mastodon servers can raise it). Fetch and cache
      // per-instance config via the instance's /api/v1/instance endpoint if
      // an operator ever runs against a non-default instance limit.
      if (
        mastodonWeightedStatusLength(statusText) > constraintPack.maxPostLength
      ) {
        throw permanent(
          "social_publication_status_too_long",
          `Rendered status exceeds ${String(constraintPack.maxPostLength)} characters`,
        );
      }

      // The frequency check, unresolved-outcome check, publish call, and
      // evidence write all run under a per-account lock (keyed by the real
      // Mastodon account identity, not application/connection — see
      // withPublicationLock): without it, two workers claiming different
      // approved actions against the same account, even from different
      // applications, could both read the same "recent publishes" snapshot
      // and both post, bypassing the rate policy. The evidence write in
      // particular must land before the lock releases — the next waiter's
      // frequency check reads recorded evidence, so an unrecorded publish
      // would look like it never happened and let a second post through
      // despite the minimum gap.
      // fn() below can fully succeed (Mastodon publish + evidence recorded)
      // and still have the surrounding advisory-lock transaction's own COMMIT
      // fail afterward (e.g. a transient connection drop). That failure has
      // nothing to do with whether the publish happened — it already did —
      // so once fn() has produced its result, any later failure here must be
      // treated the same as evidence.record() failing above: reconciliation-
      // required, never an ordinary failure a caller might retry into a
      // duplicate post.
      // Plain object (not a bare local) so TS's control-flow narrowing
      // doesn't collapse the read in the catch block below back to the
      // initializer's literal `false` — the mutation happens inside the
      // nested withPublicationLock callback, outside this function's own
      // flow graph.
      const state = { publishSucceeded: false };
      try {
        return await dependencies.withPublicationLock(
          action.companyId,
          request.accountIdentity,
          async () => {
            const unresolvedState = await dependencies.hasUnresolvedPublication(
              action.companyId,
              request.accountIdentity,
              action.id,
            );
            if (unresolvedState === "unresolved") {
              throw permanent(
                "social_publication_unresolved_prior_outcome",
                "A prior Mastodon publication on this account has an unresolved outcome and must be reconciled before another can be sent",
              );
            }
            // Computed after acquiring the lock: reading "now" before waiting
            // for the lock would let a queued action evaluate the frequency
            // policy against a stale candidate time once its turn arrives.
            let publishAt = now();
            const loadFrequency = async (at: Date) =>
              evaluateSocialPublishFrequency(
                await dependencies.loadRecentPublishTimestamps(
                  action.companyId,
                  request.accountIdentity,
                  new Date(at.getTime() - policy.windowMs).toISOString(),
                ),
                policy,
                at.toISOString(),
              );
            let frequency = await loadFrequency(publishAt);
            if (!frequency.allowed && frequency.reason === "min_gap") {
              // Only "min_gap" is honored this way, never "window_limit":
              // window_limit's own retryAfterMs can be up to a full windowMs
              // (24h by default), which isn't safe to hold this lock/
              // execution attempt open for. The shared external-action retry
              // scheduler (external-action-runtime.ts) is out of scope for
              // this slice and only applies a generic capped exponential
              // backoff (five attempts by default, summing to well under a
              // minute) with no hook for a per-error delay hint, unaware of
              // the policy's own gap — a scheduled publish that lands just
              // inside the gap (e.g. the prior post ran a few minutes late)
              // would otherwise exhaust every retry and permanently drop an
              // already-approved post.
              // ponytail: this wait is itself bounded by the execution's own
              // remaining timeout (the abort below), not by minGapMs — a
              // gap wider than the configured LANTERN_EXTERNAL_ACTION_TIMEOUT_MS
              // (default 30s, operator-tunable up to 15m) still falls through
              // to that same generic retry and can still exhaust it. Fully
              // closing that residual gap needs the shared runtime to accept
              // a caller-supplied retry delay, which is out of scope here;
              // raise LANTERN_EXTERNAL_ACTION_TIMEOUT_MS to shrink it.
              try {
                await delay(frequency.retryAfterMs, signal);
                publishAt = now();
                frequency = await loadFrequency(publishAt);
              } catch {
                // Cut short by the execution timeout, not by anything this
                // action did — fall through to the same retryable rejection
                // below so the generic retry scheduler still gets a shot.
              }
            }
            if (!frequency.allowed) {
              // Retryable, not permanent: another approved action may have
              // published between this action's proposal and its turn at
              // the lock, denying it for only the remaining gap/window
              // duration. Failing outright would silently drop an
              // already-approved publication instead of letting the runtime
              // retry it once that duration elapses.
              throw new ExternalActionExecutionError(
                `Social publication rejected by frequency policy: ${frequency.reason}`,
                `social_publication_rate_limited_${frequency.reason}`,
                true,
                false,
              );
            }

            // Authoritative pass, immediately before publishing: this action
            // can queue behind another connection holder for an arbitrary
            // amount of time, during which application/connection kill
            // switches, the manifest revision, the connection's secretRef, or
            // the package revision can all change out from under the
            // fail-fast snapshot taken before the lock was acquired. Reload
            // and re-validate everything here, as close as possible to the
            // external write, since current state is authoritative.
            let authorizedConnection = await loadAuthorizedConnection(
              action,
              request,
            );
            await loadRevisionBinding(action, request);

            const loadClientFor = (secretRef: string) => {
              let secret: string;
              try {
                secret = dependencies.loadSecret(secretRef);
              } catch (error) {
                if (error instanceof SecretResolutionError) {
                  throw permanent(
                    "credential_unavailable",
                    "Mastodon credential is unavailable",
                  );
                }
                throw error;
              }
              return dependencies.createClient(host, secret);
            };

            let client = loadClientFor(authorizedConnection.secretRef);

            // Re-verify the credential immediately before publishing: if
            // secretRef was rotated to a different account's token after the
            // last health check, posting now would publish as, and record
            // evidence attributed to, the wrong account.
            let verified = await verifyAccountIdentity(client, signal);
            if (verified.id !== accountId) {
              throw permanent(
                "social_publication_account_mismatch",
                "Mastodon credential no longer matches the connection's configured account",
              );
            }

            // verifyAccountIdentity is itself a network call of unbounded-but-
            // timeout-bounded duration, during which a kill switch, revision,
            // or the secretRef can change again — including a second rotation
            // landing during the re-verification triggered by the first one.
            // Keep re-checking authority and re-verifying the credential until
            // two consecutive checks agree that the secretRef is stable,
            // rather than stopping after a single re-check; if it never
            // stabilizes, fail closed instead of publishing with a client that
            // was already stale by the time it was built.
            const MAX_AUTHORITY_STABILIZATION_ATTEMPTS = 3;
            for (
              let attempt = 0;
              attempt < MAX_AUTHORITY_STABILIZATION_ATTEMPTS;
              attempt += 1
            ) {
              const reloadedConnection = await loadAuthorizedConnection(
                action,
                request,
              );
              await loadRevisionBinding(action, request);
              const stable =
                reloadedConnection.secretRef === authorizedConnection.secretRef;
              authorizedConnection = reloadedConnection;
              if (stable) {
                break;
              }
              if (attempt === MAX_AUTHORITY_STABILIZATION_ATTEMPTS - 1) {
                throw new ExternalActionExecutionError(
                  "Mastodon connection credential kept rotating and authority could not be stabilized before publishing",
                  "social_publication_authority_unstable",
                  true,
                  false,
                );
              }
              client = loadClientFor(authorizedConnection.secretRef);
              verified = await verifyAccountIdentity(client, signal);
              if (verified.id !== accountId) {
                throw permanent(
                  "social_publication_account_mismatch",
                  "Mastodon credential no longer matches the connection's configured account",
                );
              }
            }

            let observedAt: string;
            // Captured fresh right after the provider call actually
            // completes, not reused from the pre-publish publishAt:
            // credential-verification retries, the authority-stabilization
            // loop, or a bounded rate-limit wait can all delay the actual
            // publish well past publishAt, and this is the value persisted
            // as evidence.createdAt and fed back into the *next* proposal's
            // frequency-policy check — using the stale pre-publish instant
            // would let that next check see a shorter gap than actually
            // elapsed.
            let publishedAt: Date;
            let statusId: string;
            let statusUrl: string;
            let permalink: string | null;
            let recoveredViaReconciliation = false;
            await admit(authorizedConnection.secretRef);
            try {
              const status = await postStatusHonoringRateLimit(
                client,
                statusText,
                action.idempotencyKey,
                signal,
                async () => {
                  // The bounded rate-limit wait can itself run long enough for
                  // authority to change out from under the pre-wait snapshot
                  // (publishing disabled, connection revoked, secret rotated,
                  // package revised) — re-run the same authority and revision
                  // checks used before the first attempt, immediately before
                  // retrying the write.
                  const reloadedConnection = await loadAuthorizedConnection(
                    action,
                    request,
                  );
                  await loadRevisionBinding(action, request);
                  if (
                    reloadedConnection.secretRef !==
                    authorizedConnection.secretRef
                  ) {
                    client = loadClientFor(reloadedConnection.secretRef);
                    verified = await verifyAccountIdentity(client, signal);
                    if (verified.id !== accountId) {
                      throw permanent(
                        "social_publication_account_mismatch",
                        "Mastodon credential no longer matches the connection's configured account",
                      );
                    }
                  }
                  authorizedConnection = reloadedConnection;
                  await admit(authorizedConnection.secretRef);
                  return client;
                },
              );
              // status.created_at (Mastodon's own publish timestamp) is kept
              // as the untrusted provenance/observedAt value, distinct from
              // the trusted local publishedAt above.
              observedAt = status.created_at;
              publishedAt = now();
              statusId = status.id;
              statusUrl = status.url ?? status.uri;
              permalink = status.url ?? null;
            } catch (error) {
              const ambiguous =
                (error instanceof DOMException &&
                  error.name === "TimeoutError") ||
                // kind "network" is a mid-request failure (reset, generic I/O
                // error) that leaves whether the request landed unresolved.
                // kind "dns"/"unreachable" are provably pre-send (resolution
                // never completed, or the connection was refused/handshake
                // failed) and deliberately excluded here: they must not force
                // reconciliation, or a persistently unreachable instance would
                // permanently strand the action in "reconciling".
                (error instanceof MastodonError && error.kind === "network") ||
                // A 2xx response with an unparsable/invalid body: the HTTP
                // call itself succeeded, so the status may have actually been
                // created — only the confirmation could not be read. Do not
                // treat this the same as a definite non-2xx rejection.
                (error instanceof MastodonError &&
                  error.kind === "integrity" &&
                  error.statusCode !== null &&
                  error.statusCode >= 200 &&
                  error.statusCode < 300);
              if (!ambiguous) {
                if (error instanceof MastodonError) {
                  throw sanitizedMastodonFailure(error);
                }
                throw error;
              }
              // Publish call itself failed ambiguously (timeout/network).
              // Before deciding retry vs. fail, check whether the status
              // actually landed — never fire a second publish without ruling
              // that out first.
              const recovered = await recoverViaReconciliation(
                client,
                accountId,
                statusText,
                publishAt,
              ).catch(() => null);
              if (!recovered) {
                throw new ExternalActionExecutionError(
                  "Mastodon publish outcome is ambiguous and could not be reconciled",
                  "social_publication_outcome_unknown",
                  false,
                  true,
                );
              }
              observedAt = recovered.created_at;
              publishedAt = now();
              statusId = recovered.id;
              statusUrl = recovered.url ?? recovered.uri;
              permalink = recovered.url ?? null;
              recoveredViaReconciliation = true;
            }

            const publication: MastodonPublicationResult = {
              provider: mastodonProvider,
              adapterRevision: mastodonAdapterRevision,
              observedAt,
              kind: "status_publication",
              packageId: request.packageId,
              revision: request.revision.revision,
              revisionSha256: request.revisionSha256,
              accountIdentity: request.accountIdentity,
              statusId,
              statusUrl,
              permalink,
              contentDigestSha256: canonicalSha256(statusText),
              recoveredViaReconciliation,
            };

            // Mastodon already accepted the post by this point. Everything
            // below — building the evidence content/envelope and persisting
            // it — must be treated as one post-write operation: a schema
            // failure while building the envelope is exactly as unsafe as
            // evidence.record() itself failing (classifying either as a
            // normal failure would let the runtime retry and double-post),
            // so both are forced into reconciliation the same way.
            let evidence: Evidence;
            try {
              const content = SocialPublicationEvidenceContentSchema.parse({
                ...publication,
                schemaVersion: "1.0.0",
                epistemicStatus: "source_claim",
                captureMethod: "mastodon_rest_api",
                untrusted: true,
              });
              const contentSha256 = canonicalSha256(content);
              const evidenceId = deterministicUuid(
                `social-publisher:${action.id}:${contentSha256}`,
              );
              evidence = parseCompanyDefinition<Evidence>("Evidence", {
                id: evidenceId,
                type: "evidence",
                schemaVersion: "1.0.0",
                companyId: action.companyId,
                applicationId: action.applicationId,
                createdAt: publishedAt.toISOString(),
                createdBy: { kind: "service", id: "social-publisher" },
                traceId: action.traceId,
                causationId: action.id,
                correlationId: action.correlationId ?? action.id,
                provenance: [
                  {
                    kind: "tool",
                    source: mastodonProvider,
                    observedAt,
                    contentSha256: canonicalSha256(publication),
                    revision: mastodonAdapterRevision,
                  },
                ],
                source: SOCIAL_OFFICIAL_PUBLICATION_SOURCE,
                observedAt,
                content: content as JsonValue,
                contentSha256,
                confidence: 1,
                sensitivity: "internal",
                artifactId: null,
                expiresAt: null,
              });
              await dependencies.evidence.record(evidence);
            } catch (error) {
              throw new ExternalActionExecutionError(
                "Mastodon status was published but recording evidence failed",
                "social_publication_evidence_unrecorded",
                false,
                true,
                { cause: error },
              );
            }

            state.publishSucceeded = true;
            return {
              response: { publication, evidenceId: evidence.id },
              providerReference: `${host}:${statusId}`,
            };
          },
        );
      } catch (error) {
        if (state.publishSucceeded) {
          throw new ExternalActionExecutionError(
            "Mastodon status was published and evidence recorded, but the publication lock's transaction failed to commit",
            "social_publication_commit_unresolved",
            false,
            true,
            { cause: error },
          );
        }
        throw error;
      }
    },
  };
}

async function verifyAccountIdentity(
  client: MastodonClientLike,
  signal: AbortSignal,
): Promise<{ id: string }> {
  try {
    return await client.verifyCredentials(signal);
  } catch (error) {
    if (error instanceof MastodonError) {
      throw sanitizedMastodonFailure(error);
    }
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new ExternalActionExecutionError(
        "Mastodon credential verification timed out",
        "mastodon_verify_timeout",
        true,
        false,
      );
    }
    throw error;
  }
}

// A Mastodon instance can echo request/response body content (including
// third-party-visible identifiers) into its error text; forwarding
// `error.message` unchanged into runtime logs and operator alerts would
// leak that. Keep only the classified kind/status and a fixed message.
function sanitizedMastodonFailure(
  error: MastodonError,
): ExternalActionExecutionError {
  return new ExternalActionExecutionError(
    `Mastodon request failed (${error.kind}${
      error.statusCode !== null ? ` status ${String(error.statusCode)}` : ""
    })`,
    `mastodon_${error.kind}`,
    error.retryable,
    false,
  );
}

// ponytail: bounded ceiling on a single provider-honored wait. The shared
// external-action retry scheduler (packages/agent-runtime/src/external-action-runtime.ts)
// is out of scope for this slice and only does generic capped exponential
// backoff, unaware of Mastodon's own Retry-After window — a real rate-limit
// reset can exceed every generic attempt and permanently fail an approved
// post. Above this ceiling, fall through to that generic retry instead of
// holding the execution lease open.
const MAX_HONORED_RATE_LIMIT_WAIT_MS = 30_000;

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });
}

// Reuses the same Idempotency-Key on the single retry, so a status that
// actually landed during the wait is never double-posted (see
// postStatus's Idempotency-Key header in packages/adapters/src/mastodon.ts).
async function postStatusHonoringRateLimit(
  client: MastodonClientLike,
  statusText: string,
  idempotencyKey: string,
  signal: AbortSignal,
  revalidate: () => Promise<MastodonClientLike>,
): Promise<MastodonStatus> {
  try {
    return await client.postStatus(
      { status: statusText, idempotencyKey },
      signal,
    );
  } catch (error) {
    if (!(
      error instanceof MastodonError &&
      error.kind === "rate_limit" &&
      error.retryAfterMs !== null &&
      error.retryAfterMs <= MAX_HONORED_RATE_LIMIT_WAIT_MS
    )) {
      throw error;
    }
    try {
      await delay(error.retryAfterMs, signal);
    } catch {
      // The wait was cut short by an abort (e.g. the execution lease's own
      // timeout firing first), not by anything Mastodon did — no second
      // request was ever sent. Re-throw the original 429 instead of the
      // abort reason so the caller sees a definite, retryable rate-limit
      // rejection rather than an ambiguous timeout that would force
      // reconciliation for a request that provably never landed.
      throw error;
    }
    const revalidatedClient = await revalidate();
    return revalidatedClient.postStatus(
      { status: statusText, idempotencyKey },
      signal,
    );
  }
}

async function recoverViaReconciliation(
  client: MastodonClientLike,
  accountId: string,
  statusText: string,
  publishAt: Date,
) {
  const target = normalizePlainStatusText(statusText);
  // Deliberately does not reuse the caller's execution signal: if postStatus
  // failed ambiguously because the overall execution timeout was already
  // firing, that signal may already be aborted, and reconciliation would
  // fail before it could even ask the provider whether the post landed. Give
  // reconciliation its own fresh, bounded timeout instead.
  const recent = await client.recentStatuses(
    accountId,
    { limit: 20 },
    AbortSignal.timeout(RECONCILIATION_TIMEOUT_MS),
  );
  const cutoff = publishAt.getTime() - RECONCILIATION_CLOCK_SKEW_TOLERANCE_MS;
  return (
    recent.find(
      (candidate) =>
        normalizeStatusText(candidate.content) === target &&
        Date.parse(candidate.created_at) >= cutoff,
    ) ?? null
  );
}

export function registerSocialPublisherActionAdapter(
  registry: ExternalActionAdapterRegistry,
  database: DatabaseClient,
  environment: NodeJS.ProcessEnv,
  options: { timeoutMs: number },
  logger: LanternLogger,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  const packages = new PostgresSocialExportStore(database.sql);
  const campaigns = new PostgresCampaignStore(database.sql);
  const evidence = new PostgresEvidenceStore(database.sql);
  logger.debug("social publisher action adapter registered");
  registry.register(
    mastodonPublicationCapability,
    createSocialPublisherActionAdapter({
      admitPublication: createMastodonAdmissionGate(
        new PostgresExternalActionAdmissionStore(database.sql),
        logger,
      ),
      connections,
      packages,
      campaigns,
      evidence,
      loadApplication: async (applicationId) => {
        const rows = await database.sql<
          Array<{ company_id: string; status: string; controls: unknown }>
        >`
          SELECT app.company_id::text, app.status,
            jsonb_build_object(
              'externalActionsEnabled', controls.external_actions_enabled,
              'publishingEnabled', controls.publishing_enabled
            ) AS controls
          FROM applications app
          JOIN application_controls controls ON controls.application_id = app.id
          WHERE app.id = ${applicationId}
          LIMIT 1
        `;
        const row = rows[0];
        if (!row) return null;
        const controls = row.controls as {
          externalActionsEnabled: boolean;
          publishingEnabled: boolean;
        };
        return {
          companyId: row.company_id,
          status: row.status,
          controls,
        };
      },
      loadSecret: (reference) =>
        resolveSecret(environment, {
          name: reference,
          maxBytes: 65_536,
        }).reveal(),
      loadRecentPublishTimestamps: async (
        companyId,
        accountIdentity,
        sinceIso,
      ) => {
        // Sourced from recorded evidence, not external_actions.status:
        // the runtime only flips an action to 'succeeded' after the
        // adapter returns and the publication lock has already been
        // released, which would let a queued action miss a publish that
        // just happened. Evidence is written under the same lock, before
        // it releases, so it's always visible to the next lock holder.
        // Scoped by company (via the owning application), not
        // application_id: the same Mastodon account can be bound to a
        // connection on more than one application in the same company, and
        // the rate policy must see every publish to that account regardless
        // of which of the company's applications sent it — but must not
        // cross into an unrelated company's applications that happen to
        // reuse the same account identity string.
        // Filtered and ordered on created_at, not observed_at: observed_at
        // holds Mastodon's own status.created_at, an untrusted provider
        // clock that can run ahead of or behind this worker and would let
        // clock skew shrink or bypass the frequency policy's window.
        // created_at holds the local publishAt captured under the same
        // publication lock right before the provider call (see
        // evidence-store.ts's INSERT, which persists evidence.createdAt
        // verbatim), so it's the trusted instant policy accounting needs.
        const rows = await database.sql<Array<{ created_at: Date }>>`
          SELECT er.created_at FROM evidence_records er
          JOIN external_actions ea
            ON ea.id = er.causation_id AND ea.application_id = er.application_id
          JOIN applications app ON app.id = ea.application_id
          WHERE app.company_id = ${companyId}
            AND er.source = ${SOCIAL_OFFICIAL_PUBLICATION_SOURCE}
            AND ea.request->>'accountIdentity' = ${accountIdentity}
            AND er.created_at >= ${sinceIso}
          ORDER BY er.created_at DESC
          LIMIT 200
        `;
        return rows.map((row) => row.created_at.toISOString());
      },
      hasUnresolvedPublication: async (
        companyId,
        accountIdentity,
        excludeActionId,
      ) => {
        // A worker that crashes after the runtime flips a row to 'executing'
        // but before recording evidence leaves that row 'executing' forever —
        // lease recovery only runs at runtime startup — so an expired lease
        // must NOT be treated as "clear": that outcome is unknown, not
        // resolved, until a startup recovery pass reconciles it. A still-live
        // lease on a different 'executing' row is not a conflict: this call
        // only runs after acquiring withPublicationLock, which already
        // guarantees no other worker can be inside its own critical section
        // for this account concurrently, so a live-lease sibling is merely
        // queued behind this lock (or hasn't reached it yet) — ignore it.
        // Scoped by company, not application_id, for the same
        // cross-application account-sharing reason as
        // loadRecentPublishTimestamps above.
        // ponytail: a narrow residual race remains between this account's
        // advisory lock releasing (at the end of a sibling's own
        // withPublicationLock transaction) and the shared external-action
        // runtime persisting that sibling's row from 'executing' to
        // 'reconciling' after an ambiguous publish outcome — that write
        // happens in external-action-runtime.ts, out of scope for this
        // slice, strictly after this adapter's execute() call already
        // returned/threw and its own transaction already committed. A
        // second action queued on the very same lock could in principle
        // acquire it and read this query in that gap and see the sibling
        // still 'executing' with a live lease, indistinguishable here from
        // the legitimate "still queued" case above. Closing it fully needs
        // that status transition to happen atomically with the lock
        // release, i.e. inside the shared runtime's own claim/execute loop.
        const rows = await database.sql<Array<{ status: string }>>`
          SELECT ea.status
          FROM external_actions ea
          JOIN applications app ON app.id = ea.application_id
          WHERE app.company_id = ${companyId}
            AND ea.action_type = ${mastodonPublicationCapability}
            AND ea.request->>'accountIdentity' = ${accountIdentity}
            AND ea.id <> ${excludeActionId}
            AND (
              ea.status = 'reconciling'
              OR (ea.status = 'executing' AND ea.execution_lease_expires_at <= now())
            )
          LIMIT 1
        `;
        return rows[0] ? "unresolved" : "clear";
      },
      withPublicationLock: async <T>(
        companyId: string,
        accountIdentity: string,
        fn: () => Promise<T>,
      ): Promise<T> => {
        // Server-wide advisory lock keyed by company + the real account
        // identity, not application/connection: holding it for the
        // frequency check through the publish call serializes any
        // concurrent worker executing another approved action against the
        // same account within the same company, even one submitted through
        // a different application's connection to the same account, and
        // even though that work itself runs over separate pool
        // connections. Including companyId keeps two unrelated companies
        // that happen to reuse the same account identity string from
        // serializing against each other.
        const result = await database.sql.begin(async (tx) => {
          await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`social-publication-account:${companyId}:${accountIdentity}`}, 0))`;
          return await fn();
        });
        return result as T;
      },
      createClient: (host, accessToken) =>
        new MastodonClient(host, accessToken, {
          timeoutMs: options.timeoutMs,
        }),
    }),
  );
}

function requireExecutionAuthority(
  action: Parameters<ExternalActionAdapter["execute"]>[0]["action"],
  request: ReturnType<typeof SocialPublicationActionRequestSchema.parse>,
  application: ApplicationExecutionState | null,
  connection: IntegrationConnection | null,
): IntegrationConnection & { secretRef: string } {
  if (
    application?.companyId !== action.companyId ||
    application.status !== "active" ||
    !application.controls.externalActionsEnabled ||
    !application.controls.publishingEnabled
  ) {
    throw permanent(
      "publication_disabled",
      "Application is not authorized for social publication",
    );
  }
  if (
    !connection?.secretRef ||
    !mastodonConnectionAuthorized(
      action.applicationId,
      action.companyId,
      request.accountIdentity,
      { ...connection, healthStatus: connection.health.status },
      connection.secretRef,
    )
  ) {
    throw permanent(
      "publication_connection_unauthorized",
      "Mastodon connection is not authorized for this publication",
    );
  }
  return { ...connection, secretRef: connection.secretRef };
}

function permanent(
  code: string,
  message: string,
): ExternalActionExecutionError {
  return new ExternalActionExecutionError(message, code, false, false);
}
