import { z } from "zod";
import {
  CurrencyCodeSchema,
  IsoDateSchema,
} from "./paid-media-reconciliation.js";

export const storeProceedsStreamPrefix = "store.purchases.";
export const storeProceedsDayMilliseconds = 86_400_000;

/** Connection IDs are canonicalized at the stream boundary as well as in queries. */
export function storeProceedsStream(connectionId: string): string {
  return `${storeProceedsStreamPrefix}${z.uuid().parse(connectionId).toLowerCase()}`;
}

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
      (Date.parse(snapshot.to) - Date.parse(snapshot.from)) /
      storeProceedsDayMilliseconds;
    if (!(days >= 1 && days <= 93))
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: "Require 1–93 source report days",
      });
    if (snapshot.totals.reduce((sum, row) => sum + row.rowCount, 0) > 1250)
      context.addIssue({
        code: "custom",
        path: ["totals"],
        message: "Source row limit exceeded",
      });
    if (snapshot.sourcePartCount === 0 && snapshot.totals.length > 0)
      context.addIssue({
        code: "custom",
        path: ["sourcePartCount"],
        message: "Source totals require a downloaded part",
      });
    const keys = new Set<string>();
    snapshot.totals.forEach((row, index) => {
      if (row.day < snapshot.from || row.day >= snapshot.to)
        context.addIssue({
          code: "custom",
          path: ["totals", index, "day"],
          message: "Day is outside the source window",
        });
      if (row.partitionCount > row.rowCount)
        context.addIssue({
          code: "custom",
          path: ["totals", index, "partitionCount"],
          message: "Partitions exceed source rows",
        });
      const key = `${row.day}:${row.currency}`;
      if (keys.has(key))
        context.addIssue({
          code: "custom",
          path: ["totals", index],
          message: "Duplicate day/currency total",
        });
      keys.add(key);
    });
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
      sourceRowCount: z.number().int().positive().nullable(),
      artifactIds: z.array(z.uuid()),
    }),
  ),
});
export type EconomicsSourceAudit = z.infer<typeof EconomicsSourceAuditSchema>;
