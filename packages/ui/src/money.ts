export function microsToUsd(micros: string): string {
  const value = BigInt(micros);
  const dollars = value / 1_000_000n;
  const fraction = (value % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${dollars.toString()}.${fraction}` : dollars.toString();
}

export function usdToMicros(value: string): string | null {
  const match = /^(\d+)(?:\.(\d{0,6}))?$/.exec(value.trim());
  if (!match?.[1]) return null;
  return (
    BigInt(match[1]) * 1_000_000n +
    BigInt((match[2] ?? "").padEnd(6, "0"))
  ).toString();
}
