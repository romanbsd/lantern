import { zipSync } from "fflate";

/** Offline fixture; consumers still execute the production export parser. */
export function earningsArchive(rows: readonly string[]): Buffer {
  const text = [
    "Transaction Date,Transaction Type,Package ID,Merchant Currency,Amount (Merchant Currency)",
    ...rows,
  ].join("\n");
  const csv = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(text, "utf16le"),
  ]);
  return Buffer.from(zipSync({ "earnings.csv": csv }));
}
