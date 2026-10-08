/** Approved plaintext may contain literal angle brackets; never parse it as HTML. */
export function normalizePlainStatusText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
