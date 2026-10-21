import { z } from "zod";

export const AccountWorkspaceSchema = z.object({
  schemaVersion: z.literal("1.0.0"),
  companyId: z.uuid(),
  name: z.string().min(1),
  createdAt: z.iso.datetime(),
});

export type AccountWorkspace = z.infer<typeof AccountWorkspaceSchema>;
