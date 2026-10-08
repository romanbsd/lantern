function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(amp|lt|gt|quot|apos|#39|#(\d+)|#x([0-9a-fA-F]+));/g,
    (match, name: string, dec: string | undefined, hex: string | undefined) => {
      if (dec !== undefined || hex !== undefined) {
        const codePoint =
          dec !== undefined ? Number(dec) : parseInt(hex ?? "", 16);
        return Number.isInteger(codePoint) &&
          codePoint >= 0 &&
          codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : match;
      }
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
/** Provider HTML is decoded only at the adapter boundary. */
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
