// Mastodon HTML-escapes returned content; recovery compares decoded rendering
// with the original plaintext, not escaped HTML.
function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(amp|lt|gt|quot|apos|#39|#(\d+)|#x([0-9a-fA-F]+));/g,
    (match, name: string, dec: string | undefined, hex: string | undefined) => {
      if (dec !== undefined) return String.fromCodePoint(Number(dec));
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      switch (name) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
        case "#39":
          return "'";
        default:
          return match;
      }
    },
  );
}
/** Preserve adjacent inline spans and custom emoji; only block breaks introduce whitespace. */
export function normalizeStatusText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<img\b[^>]*\balt=["']([^"']*)["'][^>]*>/gi, "$1")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}
/** Submitted plaintext can contain literal angle brackets; never strip it as HTML. */
export function normalizePlainStatusText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
