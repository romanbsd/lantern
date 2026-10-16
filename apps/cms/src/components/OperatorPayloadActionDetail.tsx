import {
  PayloadActionDetailSchema,
  type PayloadActionDetail,
} from "@lantern/contracts";

/** Deliberately no provider navigation or mutation controls. React escapes metadata. */
export function OperatorPayloadActionDetail({
  detail,
}: {
  detail: PayloadActionDetail;
}) {
  const d = PayloadActionDetailSchema.parse(detail);
  const r = d.receipt;
  return (
    <section
      aria-label="Payload action detail"
      className="space-y-3 rounded-xl bg-white p-4 text-sm"
    >
      <h2 className="font-semibold">Content action {d.actionId}</h2>
      <p>
        Current action status: <strong>{d.currentStatus}</strong>.
      </p>
      <p>
        Final publication record:{" "}
        {d.publicationRecorded ? "recorded" : "not recorded"}. This is separate
        from the historical provider write and is not a live public-delivery
        check.
      </p>
      {r ? (
        <>
          <h3 className="font-semibold">Historical confirmed provider write</h3>
          <p>
            This receipt confirms a provider mutation, not public delivery,
            final publication success, approval or permission to replay or
            retry.
          </p>
          <a className="underline break-all" href={`#evidence-${r.evidenceId}`}>
            Receipt evidence {r.evidenceId}
          </a>
          <dl id={`evidence-${r.evidenceId}`} className="break-all space-y-1">
            <dt>First observed</dt>
            <dd>{r.observedAt}</dd>
            <dt>Operation</dt>
            <dd>{r.operation}</dd>
            <dt>Provider document</dt>
            <dd>{r.providerDocumentId}</dd>
            <dt>Provider revision</dt>
            <dd>{r.remoteRevision}</dd>
            <dt>Provider status at confirmation</dt>
            <dd>{r.status}</dd>
            <dt>Approved request digest at confirmation</dt>
            <dd>{r.requestSha256}</dd>
            <dt>Canonical URL (recorded, not checked now)</dt>
            <dd>{r.canonicalUrl}</dd>
          </dl>
        </>
      ) : (
        <p>
          No confirmed mutation receipt recorded. Legacy absence does not prove
          provider inactivity or authorize retry.
        </p>
      )}
    </section>
  );
}
