import { IsoDateTimeSchema, type Opportunity } from "@lantern/contracts";

export function OpportunityDerivationDetails({
  applicationId,
  opportunity,
}: {
  applicationId: string;
  opportunity: Opportunity;
}) {
  const derivation = opportunity.derivation;
  if (!derivation || opportunity.applicationId !== applicationId) return null;

  const recordedCooldownUntil = IsoDateTimeSchema.safeParse(
    derivation.cooldownUntil,
  );
  const cooldownUntil = recordedCooldownUntil.success
    ? new Date(recordedCooldownUntil.data)
    : null;
  const cooldownUntilIso =
    cooldownUntil !== null && Number.isFinite(cooldownUntil.getTime())
      ? cooldownUntil.toISOString()
      : null;

  return (
    <section
      aria-label="Automatic opportunity provenance"
      className="space-y-1 rounded-lg bg-lantern-ink/5 p-3 text-sm"
    >
      <p>
        Deterministic rule: <code>{derivation.ruleId}</code> · version{" "}
        <code>{derivation.ruleVersion}</code>
      </p>
      <p>
        Recorded candidate reuse window ends:{" "}
        {cooldownUntilIso !== null ? (
          <time dateTime={cooldownUntilIso}>{cooldownUntilIso} UTC</time>
        ) : (
          <>
            invalid recorded date: <code>{derivation.cooldownUntil}</code>
          </>
        )}
      </p>
      <p className="text-lantern-ink/65">
        Repeated automatic candidates for this application with the same rule
        key reuse the existing candidate within this recorded window.
      </p>
    </section>
  );
}
