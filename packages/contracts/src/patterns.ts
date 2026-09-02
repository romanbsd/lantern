import { z } from "zod";
import { ConfidenceSchema, IsoDateTimeSchema } from "./common.js";
import {
  ExperimentIdSchema,
  ApplicationIdSchema,
  SharedPatternIdSchema,
} from "./identifiers.js";

export const SharedPatternSchema = z
  .object({
    id: SharedPatternIdSchema,
    sourceApplicationId: ApplicationIdSchema,
    sourceExperimentIds: z.array(ExperimentIdSchema).min(1),
    category: z.enum(["hook", "format", "channel", "workflow"]),
    statement: z.string().min(1).max(1_000),
    confidence: ConfidenceSchema,
    minimumSampleMet: z.literal(true),
    lastValidatedAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
    prohibitedFieldsRemoved: z.literal(true),
  })
  .strict();
export type SharedPattern = z.infer<typeof SharedPatternSchema>;
