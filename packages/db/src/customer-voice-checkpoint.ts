import { canonicalSha256 } from "./canonical-json.js";

/** Keep item/privacy identity stable; only pagination belongs to this account. */
export function customerVoiceCheckpointStream(
  itemStream: string,
  accountIdentity: string,
): string {
  if (!itemStream || !accountIdentity)
    throw new Error("Customer voice checkpoint scope is required");
  return `${itemStream}.account-${canonicalSha256(accountIdentity)}`;
}
