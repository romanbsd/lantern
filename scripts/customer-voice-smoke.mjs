#!/usr/bin/env node
import {
  ChatwootSupportThemeSensor,
  createGooglePlayServiceAccountTokenProvider,
  CustomerVoiceFeedSensor,
  GooglePlayReviewSensor,
  runCustomerVoiceSmoke,
} from "../packages/adapters/dist/index.js";
import { resolveSecret } from "../packages/config/dist/index.js";

const provider = required("LANTERN_CUSTOMER_VOICE_SMOKE_PROVIDER");
const accountIdentity = required(
  "LANTERN_CUSTOMER_VOICE_SMOKE_ACCOUNT_IDENTITY",
);
const secretRef = required("LANTERN_CUSTOMER_VOICE_SMOKE_SECRET_REF");
if (!/^[A-Z][A-Z0-9_]{2,127}$/.test(secretRef))
  throw new Error(
    "LANTERN_CUSTOMER_VOICE_SMOKE_SECRET_REF must name an uppercase environment secret",
  );
const secret = resolveSecret(process.env, { name: secretRef }).reveal();
const pageSize = integer("LANTERN_CUSTOMER_VOICE_SMOKE_PAGE_SIZE", 25, 1, 100);
const cursor = optional("LANTERN_CUSTOMER_VOICE_SMOKE_CURSOR");

let sensor;
if (provider === "google-play-console") {
  sensor = new GooglePlayReviewSensor(
    createGooglePlayServiceAccountTokenProvider(secret),
    integer("LANTERN_GOOGLE_PLAY_TIMEOUT_MS", 30_000, 1_000, 120_000),
  );
} else if (provider === "customer-voice-feed") {
  const sourceKind = required("LANTERN_CUSTOMER_VOICE_SMOKE_SOURCE_KIND");
  if (!["feedback", "support_summary"].includes(sourceKind))
    throw new Error(
      "LANTERN_CUSTOMER_VOICE_SMOKE_SOURCE_KIND must be feedback or support_summary",
    );
  sensor = new CustomerVoiceFeedSensor(
    accountIdentity,
    secret,
    sourceKind,
    required("LANTERN_CUSTOMER_VOICE_SMOKE_TERMS_REFERENCE"),
    csv("LANTERN_CUSTOMER_VOICE_FEED_ALLOWED_HOSTS"),
    integer("LANTERN_CUSTOMER_VOICE_FEED_TIMEOUT_MS", 30_000, 1_000, 120_000),
  );
} else if (provider === "chatwoot") {
  const conversationStatus =
    optional("LANTERN_CUSTOMER_VOICE_SMOKE_CONVERSATION_STATUS") ?? "all";
  if (
    !["all", "open", "resolved", "pending", "snoozed"].includes(
      conversationStatus,
    )
  )
    throw new Error(
      "LANTERN_CUSTOMER_VOICE_SMOKE_CONVERSATION_STATUS is invalid",
    );
  sensor = new ChatwootSupportThemeSensor(
    accountIdentity,
    secret,
    conversationStatus,
    csv("LANTERN_CUSTOMER_VOICE_SMOKE_THEME_LABELS"),
    required("LANTERN_CUSTOMER_VOICE_SMOKE_TERMS_REFERENCE"),
    csv("LANTERN_CHATWOOT_ALLOWED_HOSTS"),
    integer("LANTERN_CHATWOOT_TIMEOUT_MS", 30_000, 1_000, 120_000),
  );
} else {
  throw new Error(
    "LANTERN_CUSTOMER_VOICE_SMOKE_PROVIDER must be google-play-console, customer-voice-feed, or chatwoot",
  );
}

const report = await runCustomerVoiceSmoke(sensor, {
  accountIdentity,
  cursor,
  pageSize,
});
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

function required(name) {
  const value = optional(name);
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function optional(name) {
  return process.env[name]?.trim() || null;
}

function csv(name) {
  const values = required(name)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (values.length === 0) throw new Error(`${name} cannot be empty`);
  return values;
}

function integer(name, fallback, minimum, maximum) {
  const value = Number(process.env[name] ?? String(fallback));
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  return value;
}
