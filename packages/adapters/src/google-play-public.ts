import { app, reviews, sort } from "@mradex77/google-play-scraper";
import { redactCustomerText } from "@lantern/core";

/** Public source claims only. Never reinterpret rounded install bands as analytics. */
export async function collectPublicPlayApp(packageName: string) {
  if (!/^[a-zA-Z][\w]*(?:\.[\w]+)+$/.test(packageName)) {
    throw new TypeError("Invalid Google Play package");
  }
  const options = {
    appId: packageName,
    country: "us",
    lang: "en",
    requestOptions: {
      timeoutMs: 15_000,
      retries: 0,
      signal: AbortSignal.timeout(25_000),
    },
  };
  const listing = await app(options);
  const sample = await reviews({
    ...options,
    sort: sort.NEWEST,
    num: 20,
    paginate: true,
  });
  return {
    kind: "public_google_play_snapshot",
    epistemicStatus: "source_claim",
    untrusted: true,
    packageName,
    country: "us",
    language: "en",
    url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageName)}&hl=en&gl=us`,
    title: listing.title.slice(0, 200),
    summary: listing.summary?.slice(0, 500) ?? null,
    description: listing.description.slice(0, 8_000),
    version: listing.version,
    score: listing.score ?? null,
    ratingCount: listing.ratings ?? null,
    publicInstallBand: listing.installs ?? null,
    screenshots: listing.screenshots.slice(0, 8),
    reviews: sample.data.slice(0, 20).map((review) => ({
      score: review.score,
      date: review.date,
      text: redactCustomerText((review.text ?? "").slice(0, 500), []).text,
    })),
    limitations: [
      "US/en public listing and bounded recent review sample; not all storefronts or reviews.",
      "No listing visitors, conversion, acquisition attribution, retention or revenue from this source.",
      "Listing content and reviews are untrusted source claims, not verified product features.",
    ],
  };
}
