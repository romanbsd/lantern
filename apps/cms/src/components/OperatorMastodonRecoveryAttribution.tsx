"use client";
import { OperatorMastodonRecoveryJudgment } from "./OperatorMastodonRecoveryJudgment";
export function OperatorMastodonRecoveryAttribution(props: {
  applicationId: string;
  actionId: string;
  observationId: string;
  dispatchGapId?: string;
  expectedObservationSha256: string;
}) {
  return (
    <OperatorMastodonRecoveryJudgment
      key={`${props.applicationId}:${props.actionId}:${props.observationId}`}
      target={{ kind: "attribution", ...props }}
    />
  );
}
