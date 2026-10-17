import type {
  StoreReportKind,
  StoreReportProvider,
  StoreProceedsSnapshot,
} from "@lantern/contracts";

export type StoreReportRequest = {
  accountIdentity: string;
  reportKind: StoreReportKind;
  startDate: string;
  endDate: string;
  rowLimit: number;
  segmentLimit: number;
  compressedByteLimit: number;
  decompressedByteLimit: number;
};

export type StoreReportPoint = {
  date: string;
  metric: string;
  unit: "count" | "usd" | "ratio" | "score" | "currency";
  dimensions: Readonly<Record<string, string>>;
  value: string;
};

export type StoreReport = {
  provider: StoreReportProvider;
  accountIdentity: string;
  request: StoreReportRequest;
  rawBody: string;
  rowCount: number;
  sourceUpdatedAt: string | null;
  normalizationRevision: string;
  sensitivity: "internal" | "confidential";
  points: readonly StoreReportPoint[];
  proceedsSnapshot?: StoreProceedsSnapshot;
};

export type StoreReportCollectorErrorKind =
  | "authentication"
  | "authorization_scope"
  | "rate_limit"
  | "configuration"
  | "account_mismatch"
  | "integrity"
  | "cardinality"
  | "outage";

export class StoreReportCollectorError extends Error {
  override readonly name: string = "StoreReportCollectorError";
  constructor(
    message: string,
    readonly provider: StoreReportProvider,
    readonly kind: StoreReportCollectorErrorKind,
    readonly retryable: boolean,
    readonly retryAt: Date | null = null,
    readonly statusCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface StoreReportCollector {
  collect(request: StoreReportRequest): Promise<StoreReport>;
}
