import { z } from "zod";
import {
  ApplicationIdSchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";

export const IntegrationProviderSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);
export const IntegrationConnectionScopeSchema = z.enum([
  "application",
  "portfolio",
]);
export const IntegrationSecretRefSchema = z
  .string()
  .min(3)
  .max(128)
  .regex(/^[A-Z][A-Z0-9_]+$/)
  .nullable();
export const IntegrationHealthStatusSchema = z.enum([
  "unchecked",
  "checking",
  "healthy",
  "expired",
  "under_scoped",
  "rate_limited",
  "misconfigured",
  "unavailable",
]);
export type IntegrationHealthStatus = z.infer<
  typeof IntegrationHealthStatusSchema
>;

const UniqueStringsSchema = z
  .array(z.string().trim().min(1).max(200))
  .max(100)
  .refine((values) => new Set(values).size === values.length, {
    message: "Values must be unique",
  });

const IntegrationConnectionInputObjectSchema = z
  .object({
    scope: IntegrationConnectionScopeSchema,
    provider: IntegrationProviderSchema,
    displayName: z.string().trim().min(1).max(200),
    capabilities: UniqueStringsSchema.min(1),
    secretRef: IntegrationSecretRefSchema,
    grantedScopes: UniqueStringsSchema,
    accountIdentity: z.string().trim().min(1).max(500),
    manifestRevision: z.string().trim().min(1).max(200),
    // Preparation is inert unless the authenticated caller explicitly enables it.
    enabled: z.boolean().optional(),
  })
  .strict();

export const IntegrationConnectionInputSchema =
  IntegrationConnectionInputObjectSchema.transform((value) => ({
    ...value,
    capabilities: [...value.capabilities].sort(),
    grantedScopes: [...value.grantedScopes].sort(),
  }));
export type IntegrationConnectionInput = z.infer<
  typeof IntegrationConnectionInputSchema
>;

export const IntegrationConnectionPatchSchema =
  IntegrationConnectionInputObjectSchema.omit({
    scope: true,
    provider: true,
    manifestRevision: true,
    enabled: true,
  })
    .partial()
    .strict()
    .refine((value) => Object.keys(value).length > 0, {
      message: "At least one field must be supplied",
    });
export type IntegrationConnectionPatch = z.infer<
  typeof IntegrationConnectionPatchSchema
>;

export const IntegrationConnectionEnabledSchema = z
  .object({ enabled: z.boolean() })
  .strict();

export const IntegrationConnectionCheckInputSchema = z
  .object({ connectionId: IntegrationConnectionIdSchema })
  .strict();

export const IntegrationConnectionContextSchema = z
  .object({ applicationId: ApplicationIdSchema })
  .strict();
