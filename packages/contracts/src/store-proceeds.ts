import { z } from "zod";
import {
  CurrencyCodeSchema,
  IsoDateSchema,
} from "./paid-media-reconciliation.js";

/** Totals of the collected source rows, not a provider finality certificate. */
export const StoreProceedsSnapshotSchema = z
  .object({
    version: z.literal(1),
    from: IsoDateSchema,
    to: IsoDateSchema,
    sourcePartCount: z.number().int().min(0).max(50),
    totals: z
      .array(
        z
          .object({
            day: IsoDateSchema,
            currency: CurrencyCodeSchema,
            rowCount: z.number().int().min(1).max(1250),
            partitionCount: z.number().int().min(1).max(1250),
            valueMicros: z.string().regex(/^-?\d{1,110}$/),
          })
          .strict(),
      )
      .max(1250),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const days =
      (Date.parse(snapshot.to) - Date.parse(snapshot.from)) / 86400000;
    const keys = snapshot.totals.map((row) => `${row.day}:${row.currency}`);
    if (
      !(days >= 1 && days <= 93) ||
      snapshot.totals.some(
        (row) =>
          row.day < snapshot.from ||
          row.day >= snapshot.to ||
          row.partitionCount > row.rowCount,
      ) ||
      new Set(keys).size !== keys.length ||
      snapshot.totals.reduce((sum, row) => sum + row.rowCount, 0) > 1250 ||
      (snapshot.sourcePartCount === 0 && snapshot.totals.length > 0)
    ) {
      context.addIssue({
        code: "custom",
        message: "Invalid source snapshot coverage or row counts",
      });
    }
  });
export type StoreProceedsSnapshot = z.infer<typeof StoreProceedsSnapshotSchema>;

export const EconomicsSourceAuditSchema = z.object({
  status: z.enum([
    "unsupported",
    "unverified",
    "partial",
    "matched",
    "blocked",
  ]),
  issues: z.array(z.string()),
  days: z.array(
    z.object({
      day: IsoDateSchema,
      status: z.enum(["matched", "missing", "mismatch", "conflict"]),
      sourceMicros: z
        .string()
        .regex(/^-?\d+$/)
        .nullable(),
      ledgerMicros: z
        .string()
        .regex(/^-?\d+$/)
        .nullable(),
      sourceRowCount: z.number().int().nonnegative(),
      artifactIds: z.array(z.uuid()),
    }),
  ),
});
export type EconomicsSourceAudit = z.infer<typeof EconomicsSourceAuditSchema>;
