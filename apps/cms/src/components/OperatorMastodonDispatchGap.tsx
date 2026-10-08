"use client";
import { OperatorMastodonRecoveryJudgment } from "./OperatorMastodonRecoveryJudgment";
export function OperatorMastodonDispatchGap(props: {
  applicationId: string;
  actionId: string;
  dispatchStartedId: string;
  expectedStartedSha256: string;
}) {
  return (
    <OperatorMastodonRecoveryJudgment
      key={`${props.applicationId}:${props.actionId}:${props.dispatchStartedId}`}
      target={{ kind: "gap", ...props }}
    />
  );
}
