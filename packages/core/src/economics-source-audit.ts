import {
  StoreProceedsSnapshotSchema,
  googlePlayCloudStorageProvider,
  storeProceedsStreamPrefix,
  storeProceedsStream,
  storeProceedsDayMilliseconds,
  type EconomicsQuery,
  type EconomicsSourceAudit,
  type StoreProceedsSnapshot,
} from "@lantern/contracts";

export type EconomicsSourceSnapshot = {
  rawArtifactId: string;
  stream: string;
  contentSha256: string;
  collectedAt: string;
  manifest: unknown;
  digestValid: boolean;
};

/** Shared batch selection for projection and audit; SQL supplies fixed-six-digit timestamps. */
export function selectEconomicsSourceDays(
  query: EconomicsQuery,
  snapshots: readonly EconomicsSourceSnapshot[],
) {
  const issues = new Set<string>();
  const valid = snapshots.flatMap((snapshot) => {
    const parsed = StoreProceedsSnapshotSchema.safeParse(snapshot.manifest);
    if (
      !parsed.success ||
      !snapshot.digestValid ||
      !snapshot.stream.startsWith(storeProceedsStreamPrefix) ||
      (query.earningsConnectionId &&
        snapshot.stream !== storeProceedsStream(query.earningsConnectionId))
    ) {
      issues.add("invalid_source_snapshot");
      return [];
    }
    return [{ ...snapshot, manifest: parsed.data }];
  });
  const days: {
    day: string;
    latest: (EconomicsSourceSnapshot & { manifest: StoreProceedsSnapshot })[];
    candidates: (EconomicsSourceSnapshot & {
      manifest: StoreProceedsSnapshot;
    })[];
    conflict: boolean;
  }[] = [];
  const to = Date.parse(query.to);
  for (
    let time = Date.parse(query.from);
    time < to;
    time += storeProceedsDayMilliseconds
  ) {
    const day = new Date(time).toISOString().slice(0, 10);
    const candidates = valid.filter(
      (row) => row.manifest.from <= day && row.manifest.to > day,
    );
    const latestTime = candidates.reduce(
      (latest, row) => (row.collectedAt > latest ? row.collectedAt : latest),
      "",
    );
    const latest = candidates
      .filter((row) => row.collectedAt === latestTime)
      .sort((a, b) => a.rawArtifactId.localeCompare(b.rawArtifactId));
    const first = latest[0];
    const conflict = latest.some(
      (row) =>
        row.contentSha256 !== first?.contentSha256 ||
        JSON.stringify(row.manifest) !== JSON.stringify(first.manifest),
    );
    days.push({ day, latest, conflict, candidates });
  }
  return { days, issues, valid };
}

/** Snapshot integrity only: absence of source rows never proves zero revenue. */
export function reconcileEconomicsSource(input: {
  query: EconomicsQuery;
  snapshots: readonly EconomicsSourceSnapshot[];
  truncated: boolean;
  ledgerTruncated?: boolean;
  ledger: readonly {
    id: string;
    rawArtifactId: string;
    day: string;
    valueMicros: string;
  }[];
  streams: ReadonlyMap<string, string>;
}): EconomicsSourceAudit {
  const issues = new Set<string>();
  if (input.query.provider !== googlePlayCloudStorageProvider)
    return { status: "unsupported", issues: [], days: [] };
  if (input.truncated) issues.add("source_snapshot_limit_exceeded");
  if (input.ledgerTruncated) issues.add("source_ledger_limit_exceeded");
  if (issues.size)
    return { status: "blocked", issues: [...issues].sort(), days: [] };
  const selection = selectEconomicsSourceDays(input.query, input.snapshots);
  for (const issue of selection.issues) issues.add(issue);
  const valid = selection.valid;
  const days: EconomicsSourceAudit["days"] = [];
  for (const { day, latest, conflict, candidates } of selection.days) {
    const rows = input.ledger.filter((row) => row.day === day);
    const ledgerMicros = rows.length
      ? rows.reduce((sum, row) => sum + BigInt(row.valueMicros), 0n).toString()
      : null;
    const streams = new Set([
      ...candidates.map((row) => row.stream),
      ...rows.map((row) => input.streams.get(row.id) ?? "unknown"),
    ]);
    if (candidates.length && streams.size !== 1)
      issues.add("overlapping_source_streams");
    const first = latest[0];
    const source = first?.manifest.totals.find(
      (row) => row.day === day && row.currency === input.query.currency,
    );
    let status: EconomicsSourceAudit["days"][number]["status"] = "missing";
    if (conflict) {
      status = "conflict";
      issues.add("conflicting_source_snapshots");
    } else if (first) {
      const ids = new Set(latest.map((row) => row.rawArtifactId));
      if (
        (source &&
          (ledgerMicros !== BigInt(source.valueMicros).toString() ||
            rows.length !== source.partitionCount ||
            rows.some((row) => !ids.has(row.rawArtifactId)))) ||
        (!source && rows.length)
      ) {
        status = "mismatch";
        issues.add("source_ledger_mismatch");
      } else if (source && rows.length) status = "matched";
    }
    days.push({
      day,
      status,
      sourceMicros: conflict ? null : (source?.valueMicros ?? null),
      ledgerMicros,
      sourceRowCount: conflict ? null : (source?.rowCount ?? null),
      artifactIds: latest.map((row) => row.rawArtifactId).sort(),
    });
  }
  let status: EconomicsSourceAudit["status"] = "partial";
  if (issues.size) status = "blocked";
  else if (!valid.length) status = "unverified";
  else if (days.every((day) => day.status === "matched")) status = "matched";
  return {
    status,
    issues: [...issues].sort(),
    days,
  };
}
