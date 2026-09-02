import { z } from "zod";
import { ApplicationSlugSchema, type Asset } from "@lantern/contracts";
import type { Publisher, PublishProviderResult } from "./coordinator.js";

const PayloadDocSchema = z
  .object({
    id: z.union([z.string(), z.number()]),
    slug: z.string().min(1),
    publishedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .loose();
type PayloadDoc = z.infer<typeof PayloadDocSchema>;

const PayloadResponseSchema = z.object({ doc: PayloadDocSchema }).loose();

const PayloadFindSchema = z.object({ docs: z.array(PayloadDocSchema) }).loose();

export class PayloadPublisher implements Publisher {
  private readonly baseUrl: URL;
  private readonly applicationSlug: string;

  constructor(
    baseUrl: string,
    private readonly apiToken: string,
    private readonly publicLearnBaseUrl: string,
    applicationSlug: string,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.baseUrl = new URL(baseUrl);
    this.applicationSlug = ApplicationSlugSchema.parse(applicationSlug);
    if (
      !["127.0.0.1", "localhost", "::1", "[::1]"].includes(
        this.baseUrl.hostname,
      )
    ) {
      throw new Error("Payload publishing endpoint must be loopback-only");
    }
  }

  async publish(
    asset: Asset,
    idempotencyKey: string,
  ): Promise<PublishProviderResult> {
    // sourceAssetId is unique in Payload, so a retry after a partial publish
    // would 400 on the POST. Reuse the existing doc when one is already there.
    const existing = await this.findBySourceAssetId(asset.id);
    if (existing) return this.toResult(existing);

    const titleSlug = asset.title
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80);
    const slug = `${titleSlug || "article"}-${asset.id.slice(0, 8)}`;
    const response = await this.fetchImplementation(
      new URL("/api/learn-pages", this.baseUrl),
      {
        method: "POST",
        headers: {
          authorization: `users API-Key ${this.apiToken}`,
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
        },
        body: JSON.stringify({
          title: asset.title,
          slug,
          applicationSlug: this.applicationSlug,
          content: asset.content,
          sourceAssetId: asset.id,
          sourceApplicationId: asset.applicationId,
          _status: "published",
        }),
        signal: AbortSignal.timeout(15_000),
        // The loopback-only guard is meaningless if fetch follows a redirect
        // to an arbitrary host, so fail closed instead of following.
        redirect: "error",
      },
    );
    if (!response.ok)
      throw new Error(
        `Payload publish failed with status ${String(response.status)}`,
      );
    const value = PayloadResponseSchema.parse(await response.json());
    return this.toResult(value.doc);
  }

  private async findBySourceAssetId(
    assetId: string,
  ): Promise<PayloadDoc | null> {
    const url = new URL("/api/learn-pages", this.baseUrl);
    url.searchParams.set("where[sourceAssetId][equals]", assetId);
    url.searchParams.set("limit", "1");
    const response = await this.fetchImplementation(url, {
      method: "GET",
      headers: { authorization: `users API-Key ${this.apiToken}` },
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    if (!response.ok)
      throw new Error(
        `Payload lookup failed with status ${String(response.status)}`,
      );
    const value = PayloadFindSchema.parse(await response.json());
    return value.docs[0] ?? null;
  }

  private toResult(doc: PayloadDoc): PublishProviderResult {
    return {
      provider: "payload",
      providerPublicationId: String(doc.id),
      canonicalUrl: new URL(
        doc.slug.replace(/^\/+/, ""),
        `${this.publicLearnBaseUrl.replace(/\/$/, "")}/`,
      ).toString(),
      publishedAt: doc.publishedAt ?? new Date().toISOString(),
    };
  }
}
