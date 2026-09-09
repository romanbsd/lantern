import {
  AppMarketCollectionInputSchema,
  AppMarketScanPlanInputSchema,
  appMarketCollectionCapability,
  type AppMarketCollectionInput,
  type AppMarketScanPlanInput,
  type RunScheduleInput,
} from "@lantern/contracts";

export const appMarketScanScheduleNames = [
  "Weekly market scan",
  "Monthly competitor set refresh",
  "Weekly keyword landscape scan",
  "Weekly studio activity scan",
  "Monthly market concentration scan",
  "Pre-release keyword snapshot",
  "Post-release keyword snapshot",
] as const;

type ScheduleDefinition = {
  name: (typeof appMarketScanScheduleNames)[number];
  cronExpression: string;
  enabled: boolean;
  input: AppMarketCollectionInput;
};

export function buildAppMarketScanSchedules(options: {
  input: AppMarketScanPlanInput;
  timezone: string;
  schemaRef: string;
  schemaHash: string;
}): readonly RunScheduleInput[] {
  const input = AppMarketScanPlanInputSchema.parse(options.input);
  const common = {
    connectionId: input.connectionId,
    country: input.country,
    freshnessDays: input.freshnessDays,
  } as const;
  const matrix = {
    kind: "keyword_matrix",
    keywords: input.keywords,
    appIds: input.appIds,
  } as const;
  const definitions: readonly ScheduleDefinition[] = [
    {
      name: "Weekly market scan",
      cronExpression: "0 8 * * 1",
      enabled: true,
      input: appMarketInput({
        ...common,
        idempotencyKey: "scheduled-weekly-market-scan",
        operation: { kind: "market_map", keyword: input.marketKeyword },
      }),
    },
    {
      name: "Monthly competitor set refresh",
      cronExpression: "30 8 1 * *",
      enabled: true,
      input: appMarketInput({
        ...common,
        idempotencyKey: "scheduled-competitor-set-refresh",
        operation: {
          kind: "share_of_search",
          keyword: input.marketKeyword,
          focusAppId: input.appIds[0],
          competitorIds: input.appIds.slice(1),
        },
      }),
    },
    {
      name: "Weekly keyword landscape scan",
      cronExpression: "0 9 * * 1",
      enabled: true,
      input: appMarketInput({
        ...common,
        idempotencyKey: "scheduled-keyword-landscape-scan",
        operation: matrix,
      }),
    },
    {
      name: "Weekly studio activity scan",
      cronExpression: "0 9 * * 2",
      enabled: true,
      input: appMarketInput({
        ...common,
        idempotencyKey: "scheduled-studio-activity-scan",
        operation: {
          kind: "studio_activity",
          studioId: input.studioId,
          months: 6,
        },
      }),
    },
    {
      name: "Monthly market concentration scan",
      cronExpression: "0 10 1 * *",
      enabled: true,
      input: appMarketInput({
        ...common,
        idempotencyKey: "scheduled-market-concentration-scan",
        operation: { kind: "market_map", keyword: input.marketKeyword },
      }),
    },
    {
      name: "Pre-release keyword snapshot",
      cronExpression: "0 0 1 1 *",
      enabled: false,
      input: appMarketInput({
        ...common,
        idempotencyKey: "scheduled-pre-release-keyword-snapshot",
        operation: matrix,
      }),
    },
    {
      name: "Post-release keyword snapshot",
      cronExpression: "0 0 1 1 *",
      enabled: false,
      input: appMarketInput({
        ...common,
        idempotencyKey: "scheduled-post-release-keyword-snapshot",
        operation: matrix,
      }),
    },
  ];

  return definitions.map((definition) => ({
    name: definition.name,
    cronExpression: definition.cronExpression,
    timezone: options.timezone,
    jitterSeconds: definition.enabled ? 900 : 0,
    misfirePolicy: "latest",
    misfireGraceSeconds: 14_400,
    maxCatchUpRuns: 1,
    enabled: definition.enabled,
    template: {
      role: "growth-analyst",
      capability: appMarketCollectionCapability,
      recipient: "worker",
      input: definition.input as RunScheduleInput["template"]["input"],
      schemaRef: options.schemaRef,
      schemaHash: options.schemaHash,
    },
  }));
}

function appMarketInput(value: unknown): AppMarketCollectionInput {
  return AppMarketCollectionInputSchema.parse(value);
}
