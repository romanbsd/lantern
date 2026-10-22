import { z } from "zod";

export const AccountAuthCapabilitiesSchema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    registrationEnabled: z.boolean(),
    emailVerificationRequired: z.boolean(),
    passwordRecoveryEnabled: z.boolean(),
  })
  .strict()
  .refine(
    (value) => !value.registrationEnabled || value.emailVerificationRequired,
    { message: "Public registration requires verified email" },
  );
export type AccountAuthCapabilities = z.infer<
  typeof AccountAuthCapabilitiesSchema
>;
