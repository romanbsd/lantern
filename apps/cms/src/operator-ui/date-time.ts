const utcDateTimeFormatter = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function formatUtcDateTime(value: string): string {
  return utcDateTimeFormatter.format(new Date(value));
}
