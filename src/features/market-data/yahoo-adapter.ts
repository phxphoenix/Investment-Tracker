import type { AssetClass } from "@/contracts/instruments";
import type {
  MarketDataAdapter,
  MarketQuote,
  SyncTargetInstrument,
} from "@/contracts/market-data";
import { d, formatFixed8 } from "@/lib/decimal";
import {
  deduplicateTargets,
  mapWithConcurrency,
  parsePositiveDecimalString,
  withRetryAndTimeout,
  type RetryOptions,
} from "./http-resilience";

export interface YahooQuoteResult {
  regularMarketPrice?: number | null;
  currency?: string | null;
}

export interface YahooQuoteClient {
  quote(symbol: string, signal?: AbortSignal): Promise<YahooQuoteResult | null>;
}

const DEFAULT_YAHOO_CLIENT: YahooQuoteClient = {
  async quote(symbol, signal) {
    const { default: yahooFinance } = await import("yahoo-finance2");
    const result = await yahooFinance.quote(symbol, undefined, {
      fetchOptions: signal ? { signal } : undefined,
    });
    if (!result) {
      return null;
    }
    return {
      regularMarketPrice: result.regularMarketPrice ?? null,
      currency: result.currency ?? null,
    };
  },
};

const SUPPORTED_ASSET_CLASSES = new Set<AssetClass>([
  "Stocks",
  "ETF",
  "Bonds",
  "Commodities",
]);

export interface YahooFinanceAdapterOptions {
  quoteClient?: YahooQuoteClient;
  concurrency?: number;
  retryOptions?: RetryOptions;
  now?: () => Date;
}

export class YahooFinanceAdapter implements MarketDataAdapter {
  readonly name = "yahoo-finance2";
  private readonly quoteClient: YahooQuoteClient;
  private readonly concurrency: number;
  private readonly retryOptions?: RetryOptions;
  private readonly now: () => Date;

  constructor(options?: YahooFinanceAdapterOptions) {
    this.quoteClient = options?.quoteClient ?? DEFAULT_YAHOO_CLIENT;
    this.concurrency = options?.concurrency ?? 5;
    this.retryOptions = options?.retryOptions;
    this.now = options?.now ?? (() => new Date());
  }

  supportsAssetClass(assetClass: AssetClass): boolean {
    return SUPPORTED_ASSET_CLASSES.has(assetClass);
  }

  async fetchQuotes(
    targets: SyncTargetInstrument[],
    signal?: AbortSignal,
  ): Promise<{
    quotes: MarketQuote[];
    failures: Array<{ instrumentId: string; ticker: string; error: string }>;
  }> {
    const uniqueTargets = deduplicateTargets(targets).filter((t) =>
      this.supportsAssetClass(t.assetClass),
    );
    const quotes: MarketQuote[] = [];
    const failures: Array<{ instrumentId: string; ticker: string; error: string }> = [];

    const settled = await mapWithConcurrency(
      uniqueTargets,
      this.concurrency,
      async (target) => {
        const result = await withRetryAndTimeout(
          (attemptSignal) => this.quoteClient.quote(target.ticker, attemptSignal),
          {
            timeoutMs: 8_000,
            maxRetries: 2,
            ...this.retryOptions,
            signal,
          },
        );

        if (!result || result.regularMarketPrice == null) {
          throw new Error(`No market price returned for ${target.ticker}`);
        }

        let priceStr = parsePositiveDecimalString(
          result.regularMarketPrice,
          `price(${target.ticker})`,
        );
        let currency = (result.currency ?? target.currency).trim();

        // LSE instruments often quote in pence (GBp/GBX) while portfolio currency is GBP
        if (
          (currency === "GBp" || currency === "GBX") &&
          target.currency.toUpperCase() === "GBP"
        ) {
          priceStr = formatFixed8(d(priceStr).div("100"));
          currency = "GBP";
        } else {
          currency = currency.toUpperCase().slice(0, 3);
        }

        return {
          instrumentId: target.instrumentId,
          ticker: target.ticker,
          mic: target.mic,
          price: priceStr,
          currency,
          provider: "yahoo-finance2" as const,
          fetchedAt: this.now(),
        };
      },
    );

    settled.forEach((outcome, index) => {
      const target = uniqueTargets[index];
      if (!target) {
        return;
      }
      if (outcome.status === "fulfilled") {
        quotes.push(outcome.value);
      } else {
        failures.push({
          instrumentId: target.instrumentId,
          ticker: target.ticker,
          error:
            outcome.reason instanceof Error
              ? outcome.reason.message
              : "Unknown Yahoo Finance adapter error",
        });
      }
    });

    return { quotes, failures };
  }
}
