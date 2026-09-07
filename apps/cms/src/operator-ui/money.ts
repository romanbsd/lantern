export function formatMicrosAsUsd(micros: string): string {
  const value = BigInt(micros);
  const dollars = value / 1_000_000n;
  const fractional = (value % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return `$${dollars.toString()}${fractional ? `.${fractional}` : ""}`;
}
