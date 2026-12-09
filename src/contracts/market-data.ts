import type { AssetClass } from "./instruments";

export interface MarketQuote {
  instrumentId: string;
  ticker: string;
  mic: string;
  price: string;
  currency: string;
  provider: "yahoo-finance2" | "coingecko" | "binance";
  fetchedAt: Date;
}

export interface SyncTargetInstrument {
  instrumentId: string;
  ticker: string;
  mic: string;
  assetClass: AssetClass;
  currency: string;
}

export interface MarketDataAdapter {
  readonly name: string;
  supportsAssetClass(assetClass: AssetClass): boolean;
  fetchQuotes(
    targets: SyncTargetInstrument[],
    signal?: AbortSignal,
  ): Promise<{
    quotes: MarketQuote[];
    failures: Array<{ instrumentId: string; ticker: string; error: string }>;
  }>;
}

export interface FxRateAdapter {
  fetchRatesForDateRange(
    currency: string,
    startDate: string,
    endDate: string,
    signal?: AbortSignal,
  ): Promise<Array<{ rateDate: string; rate: string; source: "NBP_TABLE_A" }>>;
}

export interface SyncHealthLogDto {
  id: string;
  provider: string;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  tickersAttempted: number;
  tickersSucceeded: number;
  tickersFailed: number;
  errorSummary: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface MarketHealthSummaryDto {
  staleInstrumentsCount: number;
  staleThresholdMinutes: number;
  lastSyncAt: string | null;
  recentLogs: SyncHealthLogDto[];
  failingInstruments: Array<{
    instrumentId: string;
    ticker: string;
    mic: string;
    provider: string;
    lastError: string | null;
    fetchedAt: string;
  }>;
}
