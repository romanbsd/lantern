# Customer-voice live smoke test

Status: executable production-sensor smoke path implemented; no credentialed
Google Play or first-party feed result is recorded yet.

This smoke test invokes the same `GooglePlayReviewSensor` and
`CustomerVoiceFeedSensor` used by the worker. It validates the returned shared
contract, exact provider and account binding, requested page bound, and
credential-free HTTPS terms provenance.

The JSON report deliberately contains only aggregate counts, provenance hosts,
timestamps, and SHA-256 values. It never prints review or feedback text,
external item IDs, pagination cursors, bearer tokens, service-account JSON, or
the path/query of a first-party feed URL.

## Google Play reviews

Build first, then use an application-specific service account that can read
reviews for exactly the configured package:

```sh
pnpm build

LANTERN_CUSTOMER_VOICE_SMOKE_PROVIDER=google-play-console \
LANTERN_CUSTOMER_VOICE_SMOKE_ACCOUNT_IDENTITY=applications/com.example.app \
LANTERN_CUSTOMER_VOICE_SMOKE_SECRET_REF=SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON \
SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_FILE=/etc/lantern/credentials/spore-google-play.json \
pnpm smoke:customer-voice
```

The secret reference is the name of the connection's existing worker secret,
not the credential itself. Its standard `_FILE` counterpart is supported and
preferred on a VPS. `LANTERN_GOOGLE_PLAY_TIMEOUT_MS` defaults to `30000`.

## First-party feedback or support feed

Use the connection's exact endpoint, terms reference, secret reference, source
kind, and worker host allowlist:

```sh
LANTERN_CUSTOMER_VOICE_SMOKE_PROVIDER=customer-voice-feed \
LANTERN_CUSTOMER_VOICE_SMOKE_ACCOUNT_IDENTITY=https://feedback.example.com/lantern/v1/items \
LANTERN_CUSTOMER_VOICE_SMOKE_SOURCE_KIND=feedback \
LANTERN_CUSTOMER_VOICE_SMOKE_TERMS_REFERENCE=https://feedback.example.com/terms \
LANTERN_CUSTOMER_VOICE_SMOKE_SECRET_REF=LANTERN_CUSTOMER_VOICE_FEED_TOKEN \
LANTERN_CUSTOMER_VOICE_FEED_TOKEN_FILE=/etc/lantern/credentials/customer-voice-feed-token \
LANTERN_CUSTOMER_VOICE_FEED_ALLOWED_HOSTS=feedback.example.com \
pnpm smoke:customer-voice
```

Use `support_summary` instead of `feedback` only when that is the configured
connection source kind. `LANTERN_CUSTOMER_VOICE_FEED_TIMEOUT_MS` defaults to
`30000`.

## Optional bounds and evidence

- `LANTERN_CUSTOMER_VOICE_SMOKE_PAGE_SIZE` defaults to `25` and is bounded to
  `1..100`.
- `LANTERN_CUSTOMER_VOICE_SMOKE_CURSOR` can validate a known continuation page;
  its value is never emitted.

Save the JSON report and deployment/service logs as proof. Upgrade the relevant
collector to `real-service tested` only after this command succeeds against the
selected production-equivalent provider. The smoke command does not persist
evidence in Lantern and does not itself prove the full scheduled worker path.
