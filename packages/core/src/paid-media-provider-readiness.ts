import {
  adportAdapterRevision,
  type PaidMediaDraftSpec,
  type PaidMediaUpstreamProvider,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";

/** A local mapping assessment, never an adport request or authorization to write. */
export type PaidMediaProviderDraftReadiness = {
  provider: PaidMediaUpstreamProvider;
  adapterVersion: string;
  completeDraftRepresentable: false;
  campaignShell: {
    tool: string;
    input: Record<string, string | number | readonly string[]>;
    sha256: string;
  } | null;
  mappedFields: readonly string[];
  unmappedFields: readonly string[];
  blockers: readonly string[];
};

const REMOTE_FIELDS = [
  "objective",
  "audience.countries",
  "audience.languages",
  "audience.platforms",
  "audience.ageMin",
  "audience.ageMax",
  "creatives",
  "landingUrl",
  "tracking",
  "conversionEvent",
  "startsAt",
  "endsAt",
  "bidStrategy",
  "bidCeilingMicros",
  "dailyBudgetMicros",
  "lifetimeBudgetMicros",
  "maxAuthorizedSpendMicros",
  "currency",
] as const;

type Input = {
  provider: PaidMediaUpstreamProvider;
  accountId: string;
  campaignName: string;
  appleAppId: string | null;
  localDraftEligible: boolean;
  spec: PaidMediaDraftSpec;
};

function safeBudget(micros: string, wholeUnits: boolean): number | null {
  if (!/^(0|[1-9]\d{0,18})$/.test(micros)) return null;
  const value = BigInt(micros);
  if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  if (wholeUnits && value % 1_000_000n !== 0n) return null;
  return wholeUnits ? Number(value / 1_000_000n) : Number(value);
}

/**
 * Pinned adport 0.6.1 campaign-create shapes cover only a paused campaign
 * shell. No provider currently represents Lantern's approved creative,
 * targeting, destination, conversion, and time-bounded full draft atomically.
 * Keep this assessment separate from execution: a shell MUST NOT be applied.
 */
export function assessPaidMediaProviderDraft(
  input: Input,
): PaidMediaProviderDraftReadiness {
  const blockers = ["full_draft_mapping_incomplete"];
  if (!input.localDraftEligible) blockers.push("local_draft_ineligible");
  const { provider, spec } = input;
  const mappedFields =
    provider === "apple"
      ? ["audience.countries", "dailyBudgetMicros", "currency"]
      : ["dailyBudgetMicros"];
  const unmappedFields = REMOTE_FIELDS.filter(
    (field) => !mappedFields.includes(field),
  );
  const tool = {
    google: "google_create_campaign",
    apple: "apple_create_campaign",
    microsoft: "microsoft_create_campaign",
  }[provider];
  let shell: Record<string, string | number | readonly string[]> | null = null;
  const wholeUnits = provider !== "google";
  const budget = safeBudget(spec.dailyBudgetMicros, wholeUnits);
  if (budget === null) blockers.push("campaign_shell_budget_unrepresentable");
  const nameValid =
    !!input.campaignName.trim() && input.campaignName.length <= 128;
  if (!nameValid) blockers.push("campaign_shell_name_invalid");

  if (provider === "google") {
    const objectiveUnsupported =
      spec.objective !== "web_conversion" ||
      !spec.audience.platforms.includes("web");
    if (objectiveUnsupported)
      blockers.push("campaign_shell_objective_unsupported");
    if (
      input.localDraftEligible &&
      nameValid &&
      budget !== null &&
      !objectiveUnsupported
    ) {
      shell = {
        account_id: input.accountId,
        name: input.campaignName,
        daily_budget_micros: budget,
        channel_type: "SEARCH",
        status: "PAUSED",
      };
    }
  } else if (provider === "apple") {
    const appId =
      input.appleAppId && /^\d+$/.test(input.appleAppId)
        ? Number(input.appleAppId)
        : NaN;
    const appIdValid = Number.isSafeInteger(appId) && appId > 0;
    if (!appIdValid) blockers.push("apple_app_id_missing_or_invalid");
    const objectiveUnsupported =
      spec.objective !== "app_install" ||
      !spec.audience.platforms.includes("ios");
    if (objectiveUnsupported)
      blockers.push("campaign_shell_objective_unsupported");
    if (
      input.localDraftEligible &&
      nameValid &&
      budget !== null &&
      appIdValid &&
      !objectiveUnsupported
    ) {
      shell = {
        account_id: input.accountId,
        name: input.campaignName,
        adam_id: appId,
        countries_or_regions: spec.audience.countries,
        daily_budget: budget,
        currency: spec.currency,
        status: "PAUSED",
      };
    }
  } else {
    // The tool defaults to a provider-specific Pacific timezone. Lantern has
    // an IANA reporting timezone, not a verified Bing timezone mapping.
    blockers.push("microsoft_time_zone_mapping_missing");
    if (
      spec.objective !== "web_conversion" ||
      !spec.audience.platforms.includes("web")
    )
      blockers.push("campaign_shell_objective_unsupported");
  }

  return {
    provider,
    adapterVersion: adportAdapterRevision,
    completeDraftRepresentable: false,
    campaignShell: shell
      ? {
          tool,
          input: shell,
          sha256: canonicalSha256({ tool, input: shell }),
        }
      : null,
    mappedFields,
    unmappedFields,
    blockers,
  };
}
