// PostgreSQL checks retention against its live clock. Anchor a fixture's whole
// timeline once and keep fractional seconds as text for microsecond boundaries.
export function utcFixtureTime() {
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  return (dayOffset: number, time = "00:00:00.000Z") => {
    const day = new Date(midnight.getTime() + dayOffset * 86_400_000);
    return `${day.toISOString().slice(0, 10)}T${time}`;
  };
}
