import {
  EconomicsAdvertisingSchema,
  adportProvider,
  type EconomicsAdvertising,
  type EconomicsAdvertisingBinding,
  type EconomicsAdvertisingRevision,
  type EconomicsQuery,
} from "@lantern/contracts";

export type EconomicsAdvertisingInput = {
  bindings: readonly EconomicsAdvertisingBinding[];
  reports: readonly EconomicsAdvertisingRevision[];
  catalogTruncated: boolean;
  reportsTruncated: boolean;
};

/** Latest raw revision wins, including partial/no-data corrections; never resurrect older spend. */
export function reconcileEconomicsAdvertising(
  query: EconomicsQuery,
  input: EconomicsAdvertisingInput,
): EconomicsAdvertising {
  const binding = input.bindings.find(
    (row) => row.id === query.paidMediaBindingId,
  );
  const base = {
    bindings: input.bindings,
    catalogTruncated: input.catalogTruncated,
    selectedBindingId: query.paidMediaBindingId ?? null,
    currency: binding?.currency ?? null,
    reports: [],
    missingDays: [],
    issues: [],
    spendMicros: null,
    supersededCount: 0,
  };
  if (!query.paidMediaBindingId)
    return EconomicsAdvertisingSchema.parse({
      ...base,
      status: "not_selected",
    });
  if (!binding)
    throw new Error(
      "Selected advertising binding is outside the reporting scope",
    );
  const issues = new Set<string>();
  if (input.reportsTruncated) issues.add("advertising_report_limit_exceeded");
  if (binding.reportingTimezone !== "UTC")
    issues.add("advertising_non_utc_window");
  const latest = new Map<string, EconomicsAdvertisingRevision>();
  for (const row of input.reports) {
    if (row.reportDate < query.from || row.reportDate >= query.to) {
      issues.add("advertising_window_mismatch");
      continue;
    }
    const previous = latest.get(row.reportDate);
    if (!previous || row.collectedAt > previous.collectedAt)
      latest.set(row.reportDate, row);
  }
  const reports = [...latest.values()].sort((a, b) =>
    a.reportDate.localeCompare(b.reportDate),
  );
  const signature = (row: EconomicsAdvertisingRevision) =>
    JSON.stringify([
      row.contentSha256,
      row.reportState,
      row.currency,
      row.reportingTimezone,
      row.rowCount,
      row.noData,
      row.spendMicros,
      row.hasUnboundCampaigns,
      row.sourceProvider,
    ]);
  let spend = 0n;
  const covered = new Set<string>();
  for (const row of reports) {
    if (
      input.reports.some(
        (other) =>
          other.reportDate === row.reportDate &&
          other.collectedAt === row.collectedAt &&
          signature(other) !== signature(row),
      )
    )
      issues.add("advertising_conflicting_latest_revision");
    if (row.currency !== binding.currency)
      issues.add("advertising_currency_drift");
    if (row.reportingTimezone !== "UTC")
      issues.add("advertising_non_utc_window");
    if (row.sourceProvider !== adportProvider)
      issues.add("advertising_source_mismatch");
    if (row.hasUnboundCampaigns) issues.add("advertising_unbound_campaigns");
    if (row.reportState !== "closed") issues.add("advertising_partial_report");
    if (row.noData || row.rowCount === 0 || row.spendMicros === null) {
      issues.add("advertising_unknown_spend");
      continue;
    }
    if (!/^\d{1,30}$/.test(row.spendMicros)) {
      issues.add("advertising_invalid_spend");
      continue;
    }
    covered.add(row.reportDate);
    spend += BigInt(row.spendMicros);
  }
  const missingDays: string[] = [];
  for (
    let time = Date.parse(query.from);
    time < Date.parse(query.to);
    time += 86_400_000
  ) {
    const day = new Date(time).toISOString().slice(0, 10);
    if (!covered.has(day)) missingDays.push(day);
  }
  let status: EconomicsAdvertising["status"] = "covered";
  if (issues.size) status = "blocked";
  else if (!reports.length) status = "missing";
  else if (missingDays.length) status = "partial";
  const safeReports = reports.map((row) => ({
    ...row,
    spendMicros:
      row.spendMicros !== null && /^\d{1,30}$/.test(row.spendMicros)
        ? row.spendMicros
        : null,
  }));
  return EconomicsAdvertisingSchema.parse({
    ...base,
    status,
    reports: safeReports,
    missingDays,
    issues: [...issues].sort(),
    spendMicros: issues.size || !reports.length ? null : spend.toString(),
    supersededCount: input.reports.length - reports.length,
  });
}
