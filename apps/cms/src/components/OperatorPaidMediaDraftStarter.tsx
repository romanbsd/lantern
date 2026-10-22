"use client";

import { useState, type SubmitEvent } from "react";
import {
  PaidMediaDraftSpecSchema,
  type PaidMediaDraftSpec,
} from "@lantern/contracts";
import type { PaidMediaBinding, PaidMediaDraftCatalog } from "@lantern/db";
import { amountToMicros } from "./OperatorPaidMediaControls";

const fieldClass =
  "mt-1 w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2 text-sm";

function csv(value: string, uppercase: boolean): string[] {
  return value
    .split(",")
    .map((item) =>
      uppercase ? item.trim().toUpperCase() : item.trim().toLowerCase(),
    )
    .filter(Boolean);
}

function localInstant(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** Builds a complete editable spec from canonical, application-scoped options. */
export function OperatorPaidMediaDraftStarter({
  bindings,
  catalog,
  onSpec,
}: {
  bindings: readonly PaidMediaBinding[];
  catalog: PaidMediaDraftCatalog;
  onSpec: (spec: PaidMediaDraftSpec) => void;
}) {
  const [bindingId, setBindingId] = useState(
    bindings.find((item) => item.enabled)?.id ?? "",
  );
  const [campaignId, setCampaignId] = useState(catalog.campaigns[0]?.id ?? "");
  const [creativeId, setCreativeId] = useState(catalog.creatives[0]?.id ?? "");
  const [metricId, setMetricId] = useState(catalog.metrics[0]?.id ?? "");
  const [conversionEvent, setConversionEvent] = useState(
    catalog.conversionEvents[0] ?? "",
  );
  const [host, setHost] = useState(catalog.destinationHosts[0] ?? "");
  const [path, setPath] = useState("/");
  const [objective, setObjective] = useState<
    "app_install" | "in_app_conversion" | "web_conversion"
  >("app_install");
  const [countries, setCountries] = useState("");
  const [languages, setLanguages] = useState("");
  const [platform, setPlatform] = useState<"ios" | "android" | "web">("ios");
  const [ageMin, setAgeMin] = useState("18");
  const [ageMax, setAgeMax] = useState("");
  const [sizeMin, setSizeMin] = useState("");
  const [sizeMax, setSizeMax] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [dailyBudget, setDailyBudget] = useState("");
  const [authorizedMax, setAuthorizedMax] = useState("");
  const [utmSource, setUtmSource] = useState("");
  const [utmMedium, setUtmMedium] = useState("");
  const [utmCampaign, setUtmCampaign] = useState("");
  const [assumption, setAssumption] = useState("");
  const [killCondition, setKillCondition] = useState("");
  const [message, setMessage] = useState("");
  const binding = bindings.find(
    (item) => item.id === bindingId && item.enabled,
  );
  const creative = catalog.creatives.find((item) => item.id === creativeId);
  const semantics = catalog.spendSemantics.find(
    (item) => item.provider === binding?.upstreamProvider,
  );

  function generate(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    const dailyMicros = amountToMicros(dailyBudget);
    const maximumMicros = amountToMicros(authorizedMax);
    const start = localInstant(startsAt);
    const end = localInstant(endsAt);
    if (
      !binding ||
      !creative ||
      !semantics ||
      !catalog.campaigns.some((item) => item.id === campaignId) ||
      !catalog.metrics.some((item) => item.id === metricId) ||
      !catalog.conversionEvents.includes(conversionEvent) ||
      !catalog.destinationHosts.includes(host) ||
      sizeMin.trim() === "" ||
      sizeMax.trim() === "" ||
      !start ||
      !end ||
      dailyMicros === null ||
      maximumMicros === null
    ) {
      setMessage(
        "Choose valid application-owned references, dates, and exact positive budgets.",
      );
      return;
    }
    if (!path.startsWith("/") || path.includes("?") || path.includes("#")) {
      setMessage(
        "Destination path must start with / and contain no query or fragment.",
      );
      return;
    }
    const parsed = PaidMediaDraftSpecSchema.safeParse({
      bindingId: binding.id,
      campaignId,
      experimentId: null,
      objective,
      audience: {
        countries: csv(countries, true),
        languages: csv(languages, false),
        platforms: [platform],
        ageMin: Number(ageMin),
        ageMax: ageMax === "" ? null : Number(ageMax),
        estimatedSizeMin: Number(sizeMin),
        estimatedSizeMax: Number(sizeMax),
      },
      creatives: [
        { assetId: creative.id, contentSha256: creative.contentSha256 },
      ],
      landingUrl: `https://${host}${path}`,
      tracking: {
        utmSource: utmSource.trim().toLowerCase(),
        utmMedium: utmMedium.trim().toLowerCase(),
        utmCampaign: utmCampaign.trim().toLowerCase(),
        utmContent: null,
        utmTerm: null,
      },
      conversionEvent,
      primaryMetricSeriesId: metricId,
      guardrailMetricSeriesIds: [],
      startsAt: start,
      endsAt: end,
      currency: binding.currency,
      dailyBudgetMicros: String(dailyMicros),
      lifetimeBudgetMicros: null,
      maxAuthorizedSpendMicros: String(maximumMicros),
      bidStrategy: "maximize_conversions",
      bidCeilingMicros: null,
      spendSemanticsRevision: semantics.revision,
      assumptions: [assumption],
      killConditions: killCondition.trim() ? [killCondition] : [],
    });
    if (!parsed.success) {
      setMessage(
        parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; "),
      );
      return;
    }
    onSpec(parsed.data);
  }

  return (
    <details className="rounded-xl border border-lantern-line p-3">
      <summary className="cursor-pointer text-sm font-semibold">
        Build from application records
      </summary>
      <p className="mt-2 text-xs text-lantern-muted">
        This fills the JSON editor; it does not preview, save, or contact an ad
        provider. Dates are interpreted in your browser timezone and converted
        to UTC.
      </p>
      {Object.values(catalog.truncated).some(Boolean) ? (
        <p className="mt-2 text-xs text-orange-800">
          Some options are not shown here. Use the JSON editor for a record not
          listed above; preview still verifies it.
        </p>
      ) : null}
      <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={generate}>
        <label className="text-sm">
          Bound account
          <select
            className={fieldClass}
            value={bindingId}
            onChange={(event) => setBindingId(event.target.value)}
            required
          >
            <option value="">Choose</option>
            {bindings
              .filter((item) => item.enabled)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.upstreamProvider} · {item.providerAccountId} ·{" "}
                  {item.currency}
                </option>
              ))}
          </select>
        </label>
        <label className="text-sm">
          Campaign
          <select
            className={fieldClass}
            value={campaignId}
            onChange={(event) => setCampaignId(event.target.value)}
            required
          >
            <option value="">Choose</option>
            {catalog.campaigns.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.status}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Approved creative
          <select
            className={fieldClass}
            value={creativeId}
            onChange={(event) => setCreativeId(event.target.value)}
            required
          >
            <option value="">Choose</option>
            {catalog.creatives.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} · {item.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Primary metric
          <select
            className={fieldClass}
            value={metricId}
            onChange={(event) => setMetricId(event.target.value)}
            required
          >
            <option value="">Choose</option>
            {catalog.metrics.map((item) => (
              <option key={item.id} value={item.id}>
                {item.metric} · {item.unit}
                {item.freshUntil
                  ? ` · fresh until ${item.freshUntil}`
                  : " · no baseline"}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Conversion event
          <select
            className={fieldClass}
            value={conversionEvent}
            onChange={(event) => setConversionEvent(event.target.value)}
            required
          >
            <option value="">Choose</option>
            {catalog.conversionEvents.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Allowed destination host
          <select
            className={fieldClass}
            value={host}
            onChange={(event) => setHost(event.target.value)}
            required
          >
            <option value="">Choose</option>
            {catalog.destinationHosts.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Destination path
          <input
            className={fieldClass}
            value={path}
            onChange={(event) => setPath(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          Objective
          <select
            className={fieldClass}
            value={objective}
            onChange={(event) =>
              setObjective(event.target.value as typeof objective)
            }
          >
            <option value="app_install">App install</option>
            <option value="in_app_conversion">In-app conversion</option>
            <option value="web_conversion">Web conversion</option>
          </select>
        </label>
        <label className="text-sm">
          Countries (ISO codes, comma-separated)
          <input
            className={fieldClass}
            value={countries}
            onChange={(event) => setCountries(event.target.value)}
            placeholder="US, CA"
            required
          />
        </label>
        <label className="text-sm">
          Languages (comma-separated)
          <input
            className={fieldClass}
            value={languages}
            onChange={(event) => setLanguages(event.target.value)}
            placeholder="en"
          />
        </label>
        <label className="text-sm">
          Platform
          <select
            className={fieldClass}
            value={platform}
            onChange={(event) =>
              setPlatform(event.target.value as typeof platform)
            }
          >
            <option value="ios">iOS</option>
            <option value="android">Android</option>
            <option value="web">Web</option>
          </select>
        </label>
        <label className="text-sm">
          Minimum age
          <input
            className={fieldClass}
            type="number"
            min={13}
            max={65}
            value={ageMin}
            onChange={(event) => setAgeMin(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          Maximum age (optional)
          <input
            className={fieldClass}
            type="number"
            min={13}
            max={65}
            value={ageMax}
            onChange={(event) => setAgeMax(event.target.value)}
          />
        </label>
        <label className="text-sm">
          Estimated audience minimum
          <input
            className={fieldClass}
            type="number"
            min={0}
            value={sizeMin}
            onChange={(event) => setSizeMin(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          Estimated audience maximum
          <input
            className={fieldClass}
            type="number"
            min={0}
            value={sizeMax}
            onChange={(event) => setSizeMax(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          Starts (local time)
          <input
            className={fieldClass}
            type="datetime-local"
            value={startsAt}
            onChange={(event) => setStartsAt(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          Ends (local time)
          <input
            className={fieldClass}
            type="datetime-local"
            value={endsAt}
            onChange={(event) => setEndsAt(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          Daily budget ({binding?.currency ?? "currency"} units)
          <input
            className={fieldClass}
            inputMode="decimal"
            value={dailyBudget}
            onChange={(event) => setDailyBudget(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          Maximum authorized spend ({binding?.currency ?? "currency"} units)
          <input
            className={fieldClass}
            inputMode="decimal"
            value={authorizedMax}
            onChange={(event) => setAuthorizedMax(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          UTM source
          <input
            className={fieldClass}
            value={utmSource}
            onChange={(event) => setUtmSource(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          UTM medium
          <input
            className={fieldClass}
            value={utmMedium}
            onChange={(event) => setUtmMedium(event.target.value)}
            required
          />
        </label>
        <label className="text-sm">
          UTM campaign
          <input
            className={fieldClass}
            value={utmCampaign}
            onChange={(event) => setUtmCampaign(event.target.value)}
            required
          />
        </label>
        <label className="text-sm sm:col-span-2">
          Assumption
          <input
            className={fieldClass}
            value={assumption}
            onChange={(event) => setAssumption(event.target.value)}
            required
          />
        </label>
        <label className="text-sm sm:col-span-2">
          Additional kill condition (optional)
          <input
            className={fieldClass}
            value={killCondition}
            onChange={(event) => setKillCondition(event.target.value)}
          />
        </label>
        <div className="sm:col-span-2">
          <button
            className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white"
            type="submit"
          >
            Fill editable draft spec
          </button>
        </div>
      </form>
      {message ? (
        <p role="status" className="mt-2 text-sm">
          {message}
        </p>
      ) : null}
    </details>
  );
}
