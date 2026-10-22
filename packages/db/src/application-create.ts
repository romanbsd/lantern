import {
  ApplicationIdSchema,
  CreateApplicationRequestSchema,
  OperatorApplicationSchema,
  type CreateApplicationRequest,
  type OperatorApplication,
} from "@lantern/contracts";
import type { TransactionSql } from "postgres";
import { z } from "zod";

export async function createApplicationRecord(
  transaction: TransactionSql,
  companyId: string,
  rawInput: CreateApplicationRequest,
  rawApplicationId: string,
): Promise<OperatorApplication> {
  const validatedCompanyId = z.uuid().parse(companyId);
  const input = CreateApplicationRequestSchema.parse(rawInput);
  const applicationId = ApplicationIdSchema.parse(rawApplicationId);
  const applicationRows = await transaction<
    Array<{ created_at: Date; updated_at: Date }>
  >`
    INSERT INTO applications (
      id, company_id, slug, name, status, default_monthly_budget_micros, timezone
    ) VALUES (
      ${applicationId}, ${validatedCompanyId}, ${input.slug}, ${input.name}, 'draft',
      ${input.monthlyLimitMicros}, ${input.timezone}
    )
    RETURNING created_at, updated_at
  `;
  const application = applicationRows[0];
  if (!application) throw new Error("Application insert returned no record");
  await transaction`
    INSERT INTO application_configurations (application_id, configuration)
    VALUES (${applicationId}, ${transaction.json(input.configuration)})
  `;
  await transaction`
    INSERT INTO application_controls (application_id) VALUES (${applicationId})
  `;
  await transaction`
    INSERT INTO budget_limits (
      application_id, scope, scope_id, monthly_limit_micros
    ) VALUES (
      ${applicationId}, 'application', ${applicationId}, ${input.monthlyLimitMicros}
    )
  `;
  return OperatorApplicationSchema.parse({
    id: applicationId,
    slug: input.slug,
    name: input.name,
    status: "draft",
    defaultMonthlyBudgetMicros: input.monthlyLimitMicros,
    timezone: input.timezone,
    createdAt: application.created_at.toISOString(),
    updatedAt: application.updated_at.toISOString(),
    controls: {
      externalActionsEnabled: false,
      modelActionsEnabled: false,
      publishingEnabled: false,
    },
    configuration: input.configuration,
  });
}
