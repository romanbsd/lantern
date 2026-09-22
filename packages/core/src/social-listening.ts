import type { SocialListeningEscalation } from "@lantern/contracts";
import { redactCustomerText } from "./customer-voice.js";

const htmlEntities = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
} as const;

type HtmlEntity = keyof typeof htmlEntities;

/**
 * Mastodon returns status text as sanitized HTML. Treat it as untrusted
 * data: strip tags textually (never parse/execute it) and decode only the
 * handful of named entities Mastodon's own sanitizer emits. Mastodon splits a
 * single visible token (e.g. a mention's `@` and handle) across adjacent
 * inline tags (`<span>`, `<a>`) with no surrounding whitespace in the source,
 * so those are dropped with no replacement. Block-level tags — `<p>`, `<br>`,
 * and, since Mastodon v4.2, `<li>`, `<blockquote>`, `<pre>`, `<ul>`, `<ol>` —
 * are boundaries the markup relies on to separate text, so each opening/
 * closing block tag becomes a space instead; the final whitespace collapse
 * cleans up any doubling from adjacent boundaries.
 */
const blockBoundaryTag =
  /<\/?(?:p|br|li|blockquote|pre|ul|ol)(?:\s[^>]*)?\/?>/gi;

export function stripMentionHtml(raw: string): string {
  return raw
    .replace(blockBoundaryTag, " ")
    .replace(/<[^>]*>/g, "")
    .replace(
      /&amp;|&lt;|&gt;|&quot;|&#39;/g,
      (match) => htmlEntities[match as HtmlEntity],
    )
    .replace(/\s+/g, " ")
    .trim();
}

const crisisTerms = [
  "suicide",
  "suicidal",
  "kill myself",
  "self-harm",
  "self harm",
  "overdose",
  "end my life",
] as const;

const privacyTerms = [
  "social security number",
  "home address",
  "credit card number",
  "passport number",
  "bank account number",
] as const;

const securityTerms = [
  "data breach",
  "been hacked",
  "got hacked",
  "zero-day",
  "leaked password",
  "leaked credentials",
] as const;

function includesAny(haystack: string, terms: readonly string[]): boolean {
  return terms.some((term) => haystack.includes(term));
}

/**
 * Deterministic keyword classification only — no model calls. Per
 * AGENTS.md, LLM classification is deferred; this exists to flag
 * human-review-worthy mentions, not to auto-act on them.
 */
export function classifyMentionEscalation(
  text: string,
): SocialListeningEscalation {
  const normalized = text.normalize("NFKC").toLowerCase();
  return {
    crisis: includesAny(normalized, crisisTerms),
    privacy: includesAny(normalized, privacyTerms),
    security: includesAny(normalized, securityTerms),
  };
}

export function normalizeMentionText(
  raw: string,
  configuredSensitiveTerms: readonly string[] = [],
): {
  text: string;
  redactions: Readonly<Record<string, number>>;
  escalation: SocialListeningEscalation;
} {
  const stripped = stripMentionHtml(raw);
  const escalation = classifyMentionEscalation(stripped);
  const { text, redactions } = redactCustomerText(
    stripped,
    configuredSensitiveTerms,
  );
  return { text, redactions, escalation };
}
