/** Parse the two forms of an HTTP Retry-After header into an absolute time. */
export function parseRetryAt(value: string | null): Date | null {
  if (!value) return null;
  if (/^[0-9]+$/.test(value))
    return new Date(Date.now() + Number(value) * 1_000);
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : new Date(timestamp);
}
