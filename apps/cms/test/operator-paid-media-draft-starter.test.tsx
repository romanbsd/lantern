// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaidMediaBinding, PaidMediaDraftCatalog } from "@lantern/db";
import { OperatorPaidMediaDraftStarter } from "../src/components/OperatorPaidMediaDraftStarter.js";

const bindingId = "11111111-1111-4111-8111-111111111111";
const campaignId = "22222222-2222-4222-8222-222222222222";
const creativeId = "33333333-3333-4333-8333-333333333333";
const metricId = "44444444-4444-4444-8444-444444444444";
const binding = {
  id: bindingId,
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  connectionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  upstreamProvider: "google",
  providerAccountId: "12345",
  accountIdentity: "adport://google/accounts/12345",
  monthlySpendCeilingMicros: 100_000_000,
  ceilingWarningPercent: 80,
  allowedCampaignIds: ["123"],
  reportingTimezone: "UTC",
  currency: "USD",
  enabled: true,
  attributionModel: "provider-reported",
  attributionWindow: "30d_click",
  createdBy: "operator",
} satisfies PaidMediaBinding;
const catalog: PaidMediaDraftCatalog = {
  campaigns: [{ id: campaignId, name: "Launch", status: "draft" }],
  creatives: [
    { id: creativeId, title: "Approved copy", contentSha256: "a".repeat(64) },
  ],
  metrics: [
    {
      id: metricId,
      metric: "signup_rate",
      unit: "ratio",
      freshUntil: "2026-10-06T00:00:00.000Z",
    },
  ],
  destinationHosts: ["example.com"],
  conversionEvents: ["signup_completed"],
  spendSemantics: [
    { provider: "google", revision: "google@2026-09-conservative" },
  ],
  truncated: { campaigns: false, creatives: false, metrics: false },
};

let container: HTMLDivElement;
let root: Root;
const onSpec = vi.fn();
async function render(options: PaidMediaDraftCatalog = catalog) {
  await act(async () =>
    root.render(
      <OperatorPaidMediaDraftStarter
        bindings={[binding]}
        catalog={options}
        onSpec={onSpec}
      />,
    ),
  );
}
async function set(label: string, value: string) {
  const input = [...container.querySelectorAll("input")].find((item) =>
    item.closest("label")?.textContent?.includes(label),
  );
  if (!input) throw new Error(`Missing input ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function select(label: string, value: string) {
  const input = [...container.querySelectorAll("select")].find((item) =>
    item.closest("label")?.textContent?.includes(label),
  );
  if (!input) throw new Error(`Missing select ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function fill() {
  await set("Countries", "us, ca");
  await set("Languages", "en");
  await set("Estimated audience minimum", "1000");
  await set("Estimated audience maximum", "50000");
  await set("Starts", "2026-10-05T10:00");
  await set("Ends", "2026-10-08T10:00");
  await set("Daily budget", "1.25");
  await set("Maximum authorized spend", "10");
  await set("UTM source", "Google");
  await set("UTM medium", "cpc");
  await set("UTM campaign", "launch");
  await set("Assumption", "Trailing signup rate holds.");
}
async function submit() {
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onSpec.mockReset();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("paid-media draft starter", () => {
  it("generates a validated editable spec from application-owned references and exact currency amounts", async () => {
    await render();
    await fill();
    await submit();
    expect(onSpec).toHaveBeenCalledOnce();
    expect(onSpec.mock.calls[0]![0]).toMatchObject({
      bindingId,
      campaignId,
      creatives: [{ assetId: creativeId, contentSha256: "a".repeat(64) }],
      primaryMetricSeriesId: metricId,
      landingUrl: "https://example.com/",
      audience: {
        countries: ["US", "CA"],
        languages: ["en"],
        estimatedSizeMin: 1000,
        estimatedSizeMax: 50000,
      },
      dailyBudgetMicros: "1250000",
      maxAuthorizedSpendMicros: "10000000",
      spendSemanticsRevision: "google@2026-09-conservative",
    });
    expect(Object.keys(onSpec.mock.calls[0]![0].audience).sort()).toEqual(
      [
        "ageMax",
        "ageMin",
        "countries",
        "estimatedSizeMax",
        "estimatedSizeMin",
        "languages",
        "platforms",
      ].sort(),
    );
  });

  it("uses explicitly selected application records and optional targeting fields", async () => {
    const secondCampaign = "55555555-5555-4555-8555-555555555555";
    const secondCreative = "66666666-6666-4666-8666-666666666666";
    const secondMetric = "77777777-7777-4777-8777-777777777777";
    await render({
      ...catalog,
      campaigns: [
        ...catalog.campaigns,
        { id: secondCampaign, name: "Second", status: "active" },
      ],
      creatives: [
        ...catalog.creatives,
        {
          id: secondCreative,
          title: "Second approved copy",
          contentSha256: "b".repeat(64),
        },
      ],
      metrics: [
        ...catalog.metrics,
        {
          id: secondMetric,
          metric: "retention",
          unit: "ratio",
          freshUntil: null,
        },
      ],
      destinationHosts: [...catalog.destinationHosts, "other.example.com"],
      conversionEvents: [...catalog.conversionEvents, "purchase_completed"],
      truncated: { campaigns: true, creatives: false, metrics: false },
    });
    expect(container.textContent).toContain("a record not listed above");
    await fill();
    await select("Bound account", bindingId);
    await select("Campaign", secondCampaign);
    await select("Approved creative", secondCreative);
    await select("Primary metric", secondMetric);
    await select("Conversion event", "purchase_completed");
    await select("Allowed destination host", "other.example.com");
    await select("Objective", "web_conversion");
    await select("Platform", "web");
    await set("Destination path", "/signup");
    await set("Minimum age", "21");
    await set("Maximum age", "55");
    await set("Additional kill condition", "Stop if CPA exceeds target.");
    await submit();
    expect(onSpec).toHaveBeenCalledOnce();
    expect(onSpec.mock.calls[0]![0]).toMatchObject({
      campaignId: secondCampaign,
      creatives: [{ assetId: secondCreative, contentSha256: "b".repeat(64) }],
      primaryMetricSeriesId: secondMetric,
      conversionEvent: "purchase_completed",
      objective: "web_conversion",
      landingUrl: "https://other.example.com/signup",
      audience: { platforms: ["web"], ageMin: 21, ageMax: 55 },
      killConditions: ["Stop if CPA exceeds target."],
    });
  });

  it("does not produce a spec when provider spend semantics are unavailable", async () => {
    await render({ ...catalog, spendSemantics: [] });
    await fill();
    await submit();
    expect(onSpec).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Choose valid application-owned references",
    );
  });

  it("refuses an invalid destination and missing audience estimates", async () => {
    await render();
    await fill();
    await set("Destination path", "/start?token=unsafe");
    await submit();
    expect(onSpec).not.toHaveBeenCalled();
    expect(container.textContent).toContain("no query or fragment");
    await set("Destination path", "/start");
    await set("Estimated audience minimum", "");
    await submit();
    expect(onSpec).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Choose valid application-owned references",
    );
  });

  it("refuses a stale destination removed from the application catalog", async () => {
    await render();
    await fill();
    await render({ ...catalog, destinationHosts: [] });
    await submit();
    expect(onSpec).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Choose valid application-owned references",
    );
  });
});
