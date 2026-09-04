import {
  CustomerVoiceEvidenceContentSchema,
  type CustomerVoiceEvidenceContent,
} from "@lantern/contracts";

const patterns = [
  ["email", /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu],
  ["url", /https?:\/\/[^\s<>]+/giu],
  ["handle", /(^|\s)@[\p{L}\p{N}_.-]{2,}/gu],
  ["phone", /(?<!\d)(?:\+?\d[\d ()-]{7,}\d)(?!\d)/g],
  ["ip", /\b(?:\d{1,3}\.){3}\d{1,3}\b/g],
] as const;

const defaultSensitiveTerms = [
  "diagnosis",
  "diagnosed",
  "disease",
  "disorder",
  "depression",
  "anxiety",
  "cancer",
  "pregnant",
  "pregnancy",
  "medication",
  "prescription",
  "dosage",
  "dose",
  "suicidal",
  "therapy",
  "therapist",
  "doctor",
  "patient",
] as const;

export function redactCustomerText(
  raw: string,
  configuredSensitiveTerms: readonly string[] = [],
): { text: string; redactions: Readonly<Record<string, number>> } {
  let text = raw
    .normalize("NFKC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
  const redactions: Record<string, number> = {};
  for (const [kind, pattern] of patterns) {
    text = text.replace(pattern, (match, prefix: string | undefined) => {
      redactions[kind] = (redactions[kind] ?? 0) + 1;
      return kind === "handle" && prefix
        ? `${prefix}[redacted:${kind}]`
        : `[redacted:${kind}]`;
    });
  }
  const terms = [
    ...new Set(
      [...defaultSensitiveTerms, ...configuredSensitiveTerms]
        .map((term) => term.trim().toLocaleLowerCase())
        .filter(Boolean),
    ),
  ].sort((left, right) => right.length - left.length);
  for (const term of terms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`\\b${escaped}\\b`, "giu");
    text = text.replace(pattern, () => {
      redactions.sensitive = (redactions.sensitive ?? 0) + 1;
      return "[redacted:sensitive]";
    });
  }
  return { text: text.replace(/\s+/g, " ").trim().slice(0, 4_000), redactions };
}

export function customerVoicePromptProjection(
  raw: unknown,
): CustomerVoiceEvidenceContent {
  const content = CustomerVoiceEvidenceContentSchema.parse(raw);
  return { ...content, externalKeySha256: "0".repeat(64) };
}
