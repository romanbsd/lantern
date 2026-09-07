import { createHash } from "node:crypto";
import {
  CustomerVoicePageSchema,
  type CustomerVoiceProvider,
  type CustomerVoiceSourceKind,
} from "@lantern/contracts";
import {
  CustomerVoiceSensorError,
  type CustomerVoicePageRequest,
  type CustomerVoiceSensor,
} from "./customer-voice.js";

export type CustomerVoiceSmokeReport = {
  provider: CustomerVoiceProvider;
  sourceAuthority: "official_api" | "first_party_export";
  sourceKind: CustomerVoiceSourceKind;
  accountIdentitySha256: string;
  termsHost: string;
  itemCount: number;
  tombstoneCount: number;
  itemsWithRating: number;
  itemsWithLocale: number;
  itemsWithText: number;
  oldestOccurrenceAt: string | null;
  newestUpdateAt: string | null;
  responseSha256: string;
  checks: {
    exactAccountBinding: true;
    boundedPage: true;
    validProviderContract: true;
    contentOmittedFromReport: true;
  };
};

export async function runCustomerVoiceSmoke(
  sensor: CustomerVoiceSensor,
  request: CustomerVoicePageRequest,
): Promise<CustomerVoiceSmokeReport> {
  if (
    !Number.isSafeInteger(request.pageSize) ||
    request.pageSize < 1 ||
    request.pageSize > 100
  )
    throw new CustomerVoiceSensorError(
      "Customer voice smoke page size must be an integer from 1 to 100",
      false,
    );
  const page = CustomerVoicePageSchema.parse(await sensor.collectPage(request));
  if (page.provider !== sensor.provider)
    throw new CustomerVoiceSensorError(
      "Customer voice smoke received a page for a different provider",
      false,
    );
  if (page.accountIdentity !== request.accountIdentity)
    throw new CustomerVoiceSensorError(
      "Customer voice smoke received a page outside the requested account",
      false,
    );
  if (page.items.length > request.pageSize)
    throw new CustomerVoiceSensorError(
      "Customer voice smoke received more items than the requested page bound",
      false,
    );

  const termsHost = safeTermsHost(sensor.termsReference);
  const occurrences = page.items.map((item) => item.occurredAt).sort();
  const updates = page.items.map((item) => item.updatedAt).sort();

  return {
    provider: sensor.provider,
    sourceAuthority: sensor.sourceAuthority,
    sourceKind: sensor.sourceKind,
    accountIdentitySha256: createHash("sha256")
      .update(request.accountIdentity)
      .digest("hex"),
    termsHost,
    itemCount: page.items.length,
    tombstoneCount: page.items.filter((item) => item.deleted).length,
    itemsWithRating: page.items.filter((item) => item.rating !== null).length,
    itemsWithLocale: page.items.filter((item) => item.locale !== null).length,
    itemsWithText: page.items.filter((item) => item.text !== null).length,
    oldestOccurrenceAt: occurrences[0] ?? null,
    newestUpdateAt: updates.at(-1) ?? null,
    responseSha256: page.responseSha256,
    checks: {
      exactAccountBinding: true,
      boundedPage: true,
      validProviderContract: true,
      contentOmittedFromReport: true,
    },
  };
}

function safeTermsHost(termsReference: string | null): string {
  if (!termsReference)
    throw new CustomerVoiceSensorError(
      "Customer voice smoke requires a terms reference",
      false,
    );
  let url: URL;
  try {
    url = new URL(termsReference);
  } catch (error) {
    throw new CustomerVoiceSensorError(
      "Customer voice smoke terms reference is invalid",
      false,
      undefined,
      { cause: error },
    );
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw new CustomerVoiceSensorError(
      "Customer voice smoke terms reference must be credential-free HTTPS",
      false,
    );
  return url.hostname.toLowerCase().replace(/\.$/, "");
}
