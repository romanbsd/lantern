export function formatMicrosAsUsd(micros: string): string {
  const { whole, fractional } = microsParts(micros);
  return `$${whole.toString()}${fractional ? `.${fractional}` : ""}`;
}

export function formatCurrencyMicros(
  micros: string | number,
  currency: string,
): string {
  const { whole, fractional } = microsParts(micros);
  return `${currency} ${whole.toLocaleString("en-US")}${fractional ? `.${fractional}` : ""}`;
}

function microsParts(micros: string | number) {
  const value = BigInt(micros);
  const whole = value / 1_000_000n;
  const fractional = (value % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return { whole, fractional };
}
