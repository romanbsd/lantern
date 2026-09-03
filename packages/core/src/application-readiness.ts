import type { ApplicationConfiguration } from "@lantern/contracts";

export type ApplicationReadinessTarget =
  "activation" | "evidence.collect.pagespeed";

export type ApplicationReadinessIssue = {
  code: string;
  path: string;
  message: string;
};

export type ApplicationReadiness = {
  target: ApplicationReadinessTarget;
  ready: boolean;
  issues: readonly ApplicationReadinessIssue[];
};

const nonActivatableLifecycleStages: ReadonlySet<
  ApplicationConfiguration["lifecycleStage"]
> = new Set(["idea", "sunset"]);

function activationIssues(
  configuration: ApplicationConfiguration,
): ApplicationReadinessIssue[] {
  const issues: ApplicationReadinessIssue[] = [];

  if (configuration.platforms.length === 0) {
    issues.push({
      code: "activation.platform.missing",
      path: "platforms",
      message: "At least one platform is required for activation",
    });
  }
  if (
    !configuration.locales.supported.includes(configuration.locales.primary)
  ) {
    issues.push({
      code: "activation.locale.primaryNotSupported",
      path: "locales.primary",
      message: "Primary locale must be included in supported locales",
    });
  }
  if (!configuration.hosts.primary) {
    issues.push({
      code: "activation.host.primaryMissing",
      path: "hosts.primary",
      message: "A primary host is required for activation",
    });
  }
  if (
    configuration.platforms.includes("ios") &&
    !configuration.packageIdentifiers.iosBundleId
  ) {
    issues.push({
      code: "activation.packageIdentifiers.iosBundleIdMissing",
      path: "packageIdentifiers.iosBundleId",
      message: "An iOS bundle identifier is required for activation",
    });
  }
  if (
    configuration.platforms.includes("android") &&
    !configuration.packageIdentifiers.androidPackageName
  ) {
    issues.push({
      code: "activation.packageIdentifiers.androidPackageNameMissing",
      path: "packageIdentifiers.androidPackageName",
      message: "An Android package name is required for activation",
    });
  }
  if (configuration.goals.length === 0) {
    issues.push({
      code: "activation.goals.missing",
      path: "goals",
      message: "At least one goal is required for activation",
    });
  }
  if (typeof configuration.policyVersions.product !== "string") {
    issues.push({
      code: "activation.policyVersions.productMissing",
      path: "policyVersions.product",
      message: "A product policy revision is required for activation",
    });
  }
  if (typeof configuration.rolePackVersions.marketing !== "string") {
    issues.push({
      code: "activation.rolePackVersions.marketingMissing",
      path: "rolePackVersions.marketing",
      message: "A marketing role-pack revision is required for activation",
    });
  }
  if (nonActivatableLifecycleStages.has(configuration.lifecycleStage)) {
    issues.push({
      code: "activation.lifecycleStage.unsupported",
      path: "lifecycleStage",
      message: "Lifecycle stage must not be idea or sunset for activation",
    });
  }

  return issues;
}

function pagespeedIssues(
  configuration: ApplicationConfiguration,
): ApplicationReadinessIssue[] {
  const issues: ApplicationReadinessIssue[] = [];
  if (!configuration.hosts.primary) {
    issues.push({
      code: "evidence.collect.pagespeed.primaryHostMissing",
      path: "hosts.primary",
      message: "A primary public host is required for PageSpeed collection",
    });
  }
  return issues;
}

const readinessChecks: Record<
  ApplicationReadinessTarget,
  (configuration: ApplicationConfiguration) => ApplicationReadinessIssue[]
> = {
  activation: activationIssues,
  "evidence.collect.pagespeed": pagespeedIssues,
};

export function evaluateApplicationReadiness(
  configuration: ApplicationConfiguration,
  target: ApplicationReadinessTarget,
): ApplicationReadiness {
  const issues = readinessChecks[target](configuration);
  issues.sort(
    (left, right) =>
      left.code.localeCompare(right.code) ||
      left.path.localeCompare(right.path),
  );
  return { target, ready: issues.length === 0, issues };
}
