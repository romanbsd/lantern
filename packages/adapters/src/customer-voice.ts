import { createHash } from "node:crypto";
import {
  googlePlayConsoleProvider,
  parseGooglePlayAccountIdentity,
  type CustomerVoicePage,
  type CustomerVoiceProvider,
  type CustomerVoiceSensorItem,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { z } from "zod";
import type { GooglePlayAccessTokenProvider } from "./google-play.js";

export type CustomerVoicePageRequest = {
  accountIdentity: string;
  cursor: string | null;
  pageSize: number;
};

export interface CustomerVoiceSensor {
  readonly provider: CustomerVoiceProvider;
  readonly officialApi: boolean;
  readonly termsReference: string;
  collectPage(request: CustomerVoicePageRequest): Promise<CustomerVoicePage>;
}

export class CustomerVoiceSensorError extends Error {
  override readonly name = "CustomerVoiceSensorError";
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly statusCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

const TimestampSchema = z
  .object({ seconds: z.string().regex(/^[0-9]+$/) })
  .loose();
const ReviewsPageSchema = z
  .object({
    reviews: z
      .array(
        z
          .object({
            reviewId: z.string().min(1).max(1_000),
            comments: z
              .array(
                z
                  .object({
                    userComment: z
                      .object({
                        text: z.string().max(20_000).optional(),
                        starRating: z.number().int().min(1).max(5),
                        reviewerLanguage: z.string().max(35).optional(),
                        lastModified: TimestampSchema,
                      })
                      .loose()
                      .optional(),
                  })
                  .loose(),
              )
              .max(100),
          })
          .loose(),
      )
      .max(100)
      .optional(),
    tokenPagination: z
      .object({ nextPageToken: z.string().max(4_000).optional() })
      .loose()
      .optional(),
  })
  .loose();

const publisherOrigin = "https://androidpublisher.googleapis.com";
const MAX_RESPONSE_BYTES = 512 * 1_024;

export class GooglePlayReviewSensor implements CustomerVoiceSensor {
  readonly provider = googlePlayConsoleProvider;
  readonly officialApi = true as const;
  readonly termsReference =
    "https://developers.google.com/android-publisher/terms";

  constructor(
    private readonly tokenProvider: GooglePlayAccessTokenProvider,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async collectPage(raw: CustomerVoicePageRequest): Promise<CustomerVoicePage> {
    const { packageName } = parseGooglePlayAccountIdentity(raw.accountIdentity);
    const pageSize = Math.min(Math.max(raw.pageSize, 1), 100);
    const url = new URL(
      `/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/reviews`,
      publisherOrigin,
    );
    url.searchParams.set("maxResults", String(pageSize));
    if (raw.cursor) url.searchParams.set("token", raw.cursor);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const token = await this.tokenProvider.getAccessToken();
      const response = await this.fetchImplementation(url, {
        headers: { authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      const body = await boundedBody(response);
      if (!response.ok) {
        throw new CustomerVoiceSensorError(
          `Google Play reviews request failed with status ${String(response.status)}`,
          response.status === 429 || response.status >= 500,
          response.status,
        );
      }
      const parsed = ReviewsPageSchema.parse(JSON.parse(body));
      const items = (parsed.reviews ?? []).flatMap((review) => {
        const comment = [...review.comments]
          .reverse()
          .find((candidate) => candidate.userComment)?.userComment;
        if (!comment) return [];
        const timestamp = new Date(
          Number(comment.lastModified.seconds) * 1_000,
        ).toISOString();
        return [
          {
            externalId: review.reviewId,
            occurredAt: timestamp,
            updatedAt: timestamp,
            deleted: false,
            rating: comment.starRating,
            locale: comment.reviewerLanguage ?? null,
            text: comment.text ?? "",
          } satisfies CustomerVoiceSensorItem,
        ];
      });
      this.logger?.info(
        {
          eventType: "adapter.google_play_reviews.page_collected",
          packageName,
          itemCount: items.length,
          hasNextPage: Boolean(parsed.tokenPagination?.nextPageToken),
        },
        "Google Play review page collected",
      );
      return {
        provider: this.provider,
        accountIdentity: raw.accountIdentity,
        items,
        nextCursor: parsed.tokenPagination?.nextPageToken ?? null,
        responseSha256: createHash("sha256").update(body).digest("hex"),
      };
    } catch (error) {
      if (error instanceof CustomerVoiceSensorError) throw error;
      if (error instanceof Error && error.name === "AbortError")
        throw new CustomerVoiceSensorError(
          "Google Play reviews request timed out",
          true,
          undefined,
          { cause: error },
        );
      throw new CustomerVoiceSensorError(
        "Google Play reviews response was invalid",
        false,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}

async function boundedBody(response: Response): Promise<string> {
  const body = await response.text();
  if (Buffer.byteLength(body, "utf8") > MAX_RESPONSE_BYTES)
    throw new CustomerVoiceSensorError(
      "Google Play reviews response exceeded the byte limit",
      false,
    );
  return body;
}
