import {
  ApplicationConfigurationSchema,
  type ApplicationConfiguration,
} from "@lantern/contracts";

export type ApplicationProfileFields = {
  productSummary: string;
  verifiedProductClaims?: string;
  ga4PropertyId?: string;
  lifecycleStage: ApplicationConfiguration["lifecycleStage"];
  platforms: ApplicationConfiguration["platforms"];
  iosBundleId: string;
  androidPackageName: string;
  goalSlug: string;
  goalTitle: string;
  goalTargetMetric: string;
  goalDescription: string;
  productPolicyRevision: string;
  marketingRoleRevision: string;
};

export type ParsedApplicationProfile =
  | { ok: true; configuration: ApplicationConfiguration }
  | { ok: false; message: string };

export function parseApplicationProfileJson(
  source: string,
): ParsedApplicationProfile {
  try {
    const configuration = ApplicationConfigurationSchema.parse(
      JSON.parse(source),
    );
    return { ok: true, configuration };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error ? error.message : "Invalid application profile",
    };
  }
}

export function applicationProfileFields(
  configuration: ApplicationConfiguration,
): ApplicationProfileFields {
  const firstGoal = configuration.goals[0];
  return {
    productSummary: configuration.productSummary,
    ga4PropertyId: (configuration.analytics.ga4PropertyId ?? "").replace(
      /^properties\//,
      "",
    ),
    verifiedProductClaims: (configuration.verifiedProductClaims ?? []).join(
      "\n",
    ),
    lifecycleStage: configuration.lifecycleStage,
    platforms: configuration.platforms,
    iosBundleId: configuration.packageIdentifiers.iosBundleId ?? "",
    androidPackageName:
      configuration.packageIdentifiers.androidPackageName ?? "",
    goalSlug: firstGoal?.slug ?? "",
    goalTitle: firstGoal?.title ?? "",
    goalTargetMetric: firstGoal?.targetMetric ?? "",
    goalDescription: firstGoal?.description ?? "",
    productPolicyRevision: configuration.policyVersions.product ?? "",
    marketingRoleRevision: configuration.rolePackVersions.marketing ?? "",
  };
}

export function applyApplicationProfileFields(
  configuration: ApplicationConfiguration,
  fields: ApplicationProfileFields,
): unknown {
  const goals = [...configuration.goals];
  const hasGoalInput =
    fields.goalSlug.trim() !== "" ||
    fields.goalTitle.trim() !== "" ||
    fields.goalDescription.trim() !== "" ||
    fields.goalTargetMetric.trim() !== "";
  // Clearing existing goal fields must validate as an invalid draft, not silently
  // restore the old goal or delete/promote another one. Removal is explicit JSON.
  if (hasGoalInput || goals.length > 0) {
    const goal = {
      slug: fields.goalSlug.trim(),
      title: fields.goalTitle.trim(),
      description: fields.goalDescription.trim(),
      ...(fields.goalTargetMetric.trim()
        ? { targetMetric: fields.goalTargetMetric.trim() }
        : {}),
    };
    if (goals.length > 0) goals[0] = goal;
    else goals.push(goal);
  }

  const policyVersions = { ...configuration.policyVersions };
  if (fields.productPolicyRevision.trim()) {
    policyVersions.product = fields.productPolicyRevision.trim();
  } else {
    delete policyVersions.product;
  }

  const rolePackVersions = { ...configuration.rolePackVersions };
  if (fields.marketingRoleRevision.trim()) {
    rolePackVersions.marketing = fields.marketingRoleRevision.trim();
  } else {
    delete rolePackVersions.marketing;
  }

  return {
    ...configuration,
    productSummary: fields.productSummary,
    analytics: {
      ...configuration.analytics,
      ga4PropertyId:
        fields.ga4PropertyId === undefined ||
        fields.ga4PropertyId.trim() ===
          (configuration.analytics.ga4PropertyId ?? "").replace(
            /^properties\//,
            "",
          )
          ? configuration.analytics.ga4PropertyId
          : fields.ga4PropertyId.trim() || null,
    },
    verifiedProductClaims: (fields.verifiedProductClaims ?? "")
      .split("\n")
      .map((claim) => claim.trim())
      .filter(Boolean),
    lifecycleStage: fields.lifecycleStage,
    platforms: fields.platforms,
    packageIdentifiers: {
      ...configuration.packageIdentifiers,
      iosBundleId: fields.iosBundleId.trim() || null,
      androidPackageName: fields.androidPackageName.trim() || null,
    },
    goals,
    policyVersions,
    rolePackVersions,
  };
}
