import { createHash } from "node:crypto";
import {
  CustomerVoiceFeedUrlSchema,
  CustomerVoiceSensorItemSchema,
  customerVoiceFeedProvider,
  type CustomerVoicePage,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { z } from "zod";
import {
  CustomerVoiceSensorError,
  readBoundedCustomerVoiceBody,
  type CustomerVoicePageRequest,
  type CustomerVoiceSensor,
} from "./customer-voice.js";

const FeedPageSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    items: CustomerVoiceSensorItemSchema.array().max(100),
    nextCursor: z.string().min(1).max(4_000).nullable().default(null),
  })
  .strict();

export type CustomerVoiceFeedSourceKind = "feedback" | "support_summary";

export class CustomerVoiceFeedSensor implements CustomerVoiceSensor {
  readonly provider = customerVoiceFeedProvider;
  readonly sourceAuthority = "first_party_export" as const;

  constructor(
    private readonly endpoint: string,
    private readonly bearerToken: string,
    readonly sourceKind: CustomerVoiceFeedSourceKind,
    readonly termsReference: string,
    private readonly allowedHosts: readonly string[],
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {
    assertConfiguredEndpoint(endpoint, allowedHosts);
    CustomerVoiceFeedUrlSchema.parse(termsReference);
    if (!bearerToken.trim())
      throw new CustomerVoiceSensorError(
        "Customer voice feed bearer token is empty",
        false,
      );
  }

  async collectPage(raw: CustomerVoicePageRequest): Promise<CustomerVoicePage> {
    if (raw.accountIdentity !== this.endpoint)
      throw new CustomerVoiceSensorError(
        "Customer voice feed request escaped its configured endpoint",
        false,
      );
    const url = new URL(this.endpoint);
    url.searchParams.set(
      "limit",
      String(Math.min(Math.max(raw.pageSize, 1), 100)),
    );
    if (raw.cursor) url.searchParams.set("cursor", raw.cursor);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImplementation(url, {
        headers: {
          accept: "application/vnd.lantern.customer-voice.v1+json",
          authorization: `Bearer ${this.bearerToken}`,
        },
        redirect: "error",
        signal: controller.signal,
      });
      const body = await readBoundedCustomerVoiceBody(
        response,
        "Customer voice feed response exceeded the byte limit",
      );
      if (!response.ok)
        throw new CustomerVoiceSensorError(
          `Customer voice feed request failed with status ${String(response.status)}`,
          response.status === 408 ||
            response.status === 425 ||
            response.status === 429 ||
            response.status >= 500,
          response.status,
        );
      const parsed = FeedPageSchema.parse(JSON.parse(body));
      this.logger?.info(
        {
          eventType: "adapter.customer_voice_feed.page_collected",
          endpointHost: url.hostname,
          sourceKind: this.sourceKind,
          itemCount: parsed.items.length,
          hasNextPage: parsed.nextCursor !== null,
        },
        "Customer voice feed page collected",
      );
      return {
        provider: this.provider,
        accountIdentity: this.endpoint,
        items: parsed.items,
        nextCursor: parsed.nextCursor,
        responseSha256: createHash("sha256").update(body).digest("hex"),
      };
    } catch (error) {
      if (error instanceof CustomerVoiceSensorError) throw error;
      if (error instanceof Error && error.name === "AbortError")
        throw new CustomerVoiceSensorError(
          "Customer voice feed request timed out",
          true,
          undefined,
          { cause: error },
        );
      throw new CustomerVoiceSensorError(
        "Customer voice feed response was invalid",
        false,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}

function assertConfiguredEndpoint(
  raw: string,
  allowedHosts: readonly string[],
): void {
  const url = CustomerVoiceFeedUrlSchema.parse(raw);
  const hostname = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  const allowed = allowedHosts.some(
    (candidate) =>
      candidate.trim().toLowerCase().replace(/\.$/, "") === hostname,
  );
  if (!allowed)
    throw new CustomerVoiceSensorError(
      `Customer voice feed host is not allowlisted: ${hostname}`,
      false,
    );
}
