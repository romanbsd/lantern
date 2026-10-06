import { AutonomyLedgerDiagnosticSchema } from "@lantern/contracts";

/** Advisory display only; never supplies accounting to a command. */
export function OperatorLedgerCompleteness({
  raw,
  label,
  expected,
}: {
  raw: unknown;
  label: string;
  expected: {
    applicationId: string;
    capability: string;
    actionType: string;
    policyRevisionId: string | null;
    policySha256: string | null;
    asOf: string;
  };
}) {
  if (raw === undefined) return null;
  const parsed = AutonomyLedgerDiagnosticSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.applicationId !== expected.applicationId ||
    parsed.data.capability !== expected.capability ||
    parsed.data.actionType !== expected.actionType ||
    parsed.data.excludedReservationId !== undefined ||
    parsed.data.policyRevisionId !== expected.policyRevisionId ||
    parsed.data.policySha256 !== expected.policySha256 ||
    parsed.data.asOf !== expected.asOf
  )
    return (
      <p role="alert">
        {label}: ledger diagnostic unavailable or invalid. Do not infer complete
        accounting.
      </p>
    );
  const d = parsed.data;
  return (
    <section className="border p-3 space-y-2">
      <h4 className="font-semibold">{label}: ledger completeness</h4>
      <p>
        {d.status === "complete"
          ? "Complete for this policy read; not permission to execute."
          : d.status === "out_of_range"
            ? "Accounting totals exceed the canonical money range; spend remains unavailable."
            : "Accounting blocked by unclassified exposure or invalid settlement; spend remains unavailable."}
      </p>
      <p>
        Application {d.applicationId} · Policy {d.policyRevisionId} · Window [
        {d.windowStart}, {d.asOf}).
      </p>
      <p>
        Blocking reservations: {String(d.blockerCount)}
        {d.truncated
          ? " (bounded sample below; additional blockers are not shown)"
          : ""}
        .
      </p>
      <ul>
        {d.blockers.map((b) => (
          <li key={b.reservationId}>
            Reservation {b.reservationId} · {b.status} · {b.reasons.join(", ")}
          </li>
        ))}
      </ul>
      <p>
        Do not infer cost purpose from tool names, backfill classifications,
        release funds or replay calls from this diagnostic. Existing recovery
        and reconciliation safeguards remain required.
      </p>
    </section>
  );
}
