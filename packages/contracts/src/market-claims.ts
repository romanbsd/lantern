import { z } from "zod";
import { ConfidenceSchema, IsoDateTimeSchema } from "./common.js";

export const marketClaimCapability = "evidence.record.market_claim";

export const MarketClaimSourceUrlSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(2_048)
      .refine((value) => {
        try {
          const url = new URL(value);
          if (
            url.protocol !== "https:" ||
            url.username !== "" ||
            url.password !== "" ||
            url.hash !== ""
          )
            return false;
          if (url.search === "") return true;
          const packageName = url.searchParams.get("id");
          return (
            url.origin === "https://play.google.com" &&
            url.pathname === "/store/apps/details" &&
            packageName !== null &&
            /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(
              packageName,
            ) &&
            url.search === `?id=${packageName}`
          );
        } catch {
          return false;
        }
      }, "Source URL must be credential-free HTTPS without fragments or unsafe query parameters"),
  );

export const MarketClaimInputSchema = z
  .object({
    competitorName: z.string().trim().min(1).max(200),
    productName: z.string().trim().min(1).max(200).nullable().default(null),
    claim: z.string().trim().min(1).max(3_000),
    sourceUrl: MarketClaimSourceUrlSchema,
    sourceTitle: z.string().trim().min(1).max(500).nullable().default(null),
    observedAt: IsoDateTimeSchema,
    sourcePublishedAt: IsoDateTimeSchema.nullable().default(null),
    confidence: ConfidenceSchema,
    freshnessDays: z.number().int().min(1).max(365).default(30),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.sourcePublishedAt !== null &&
      Date.parse(value.sourcePublishedAt) > Date.parse(value.observedAt)
    ) {
      context.addIssue({
        code: "custom",
        message: "sourcePublishedAt cannot be later than observedAt",
        path: ["sourcePublishedAt"],
      });
    }
  });
export type MarketClaimInput = z.infer<typeof MarketClaimInputSchema>;

export const MarketClaimEvidenceContentSchema = z
  .object({
    kind: z.literal("market_claim"),
    schemaVersion: z.literal("1.0.0"),
    epistemicStatus: z.literal("source_claim"),
    competitorName: z.string().min(1).max(200),
    productName: z.string().min(1).max(200).nullable(),
    claim: z.string().min(1).max(3_000),
    sourceUrl: MarketClaimSourceUrlSchema,
    sourceTitle: z.string().min(1).max(500).nullable(),
    sourcePublishedAt: IsoDateTimeSchema.nullable(),
    captureMethod: z.enum(["submitted_reference", "unifapi_seo_serp"]),
    untrusted: z.literal(true),
  })
  .strict();
export type MarketClaimEvidenceContent = z.infer<
  typeof MarketClaimEvidenceContentSchema
>;
