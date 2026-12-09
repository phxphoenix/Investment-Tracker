import type { AssetClass } from "@/contracts/instruments";
import type {
  MarketDataAdapter,
  MarketQuote,
  SyncTargetInstrument,
} from "@/contracts/market-data";
import {
  HttpStatusError,
  deduplicateTargets,
  mapWithConcurrency,
  parsePositiveDecimalString,
  parseRetryAfterMs,
  withRetryAndTimeout,
  type RetryOptions,
} from "./http-resilience";

export const DEFAULT_COINGECKO_ID_MAP: Readonly<Record<string, string>> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  SOL: "solana",
  ADA: "cardano",
  XRP: "ripple",
  DOT: "polkadot",
  AVAX: "avalanche-2",
  LINK: "chainlink",
  LTC: "litecoin",
  DOGE: "dogecoin",
  MATIC: "matic-network",
  POL: "polygon-ecosystem-token",
  BNB: "binancecoin",
  USDT: "tether",
  USDC: "usd-coin",
};

export interface CoinGeckoAdapterOptions {
  fetchFn?: typeof fetch;
  idMap?: Readonly<Record<string, string>>;
  retryOptions?: RetryOptions;
  now?: () => Date;
  enableBinanceFallback?: boolean;
}

function extractBaseSymbol(ticker: string): string {
  const upper = ticker.trim().toUpperCase();
  const dashIdx = upper.indexOf("-");
  if (dashIdx > 0) {
    return upper.slice(0, dashIdx);
  }
  const slashIdx = upper.indexOf("/");
  if (slashIdx > 0) {
    return upper.slice(0, slashIdx);
  }
  return upper;
}

function toBinancePair(baseSymbol: string, quoteCurrency: string): string {
  const quote = quoteCurrency.trim().toUpperCase();
  const binanceQuote = quote === "USD" ? "USDT" : quote;
  return `${baseSymbol}${binanceQuote}`;
}

export class CoinGeckoAdapter implements MarketDataAdapter {
  readonly name = "coingecko";
  private readonly fetchFn: typeof fetch;
  private readonly idMap: Readonly<Record<string, string>>;
  private readonly retryOptions?: RetryOptions;
  private readonly now: () => Date;
  private readonly enableBinanceFallback: boolean;

  constructor(options?: CoinGeckoAdapterOptions) {
    this.fetchFn = options?.fetchFn ?? fetch;
    this.idMap = options?.idMap ?? DEFAULT_COINGECKO_ID_MAP;
    this.retryOptions = options?.retryOptions;
    this.now = options?.now ?? (() => new Date());
    this.enableBinanceFallback = options?.enableBinanceFallback ?? true;
  }

  supportsAssetClass(assetClass: AssetClass): boolean {
    return assetClass === "Cryptocurrencies";
  }

  async fetchQuotes(
    targets: SyncTargetInstrument[],
    signal?: AbortSignal,
  ): Promise<{
    quotes: MarketQuote[];
    failures: Array<{ instrumentId: string; ticker: string; error: string }>;
  }> {
    const cryptoTargets = deduplicateTargets(targets).filter((t) =>
      this.supportsAssetClass(t.assetClass),
    );
    if (cryptoTargets.length === 0) {
      return { quotes: [], failures: [] };
    }

    const quotes: MarketQuote[] = [];
    const unresolved: Array<{ target: SyncTargetInstrument; reason?: string }> = [];

    const mapped = cryptoTargets.map((target) => {
      const base = extractBaseSymbol(target.ticker);
      return {
        target,
        base,
        cgId: this.idMap[base] ?? null,
        vsCurrency: target.currency.trim().toLowerCase(),
      };
    });

    const cgIds = [...new Set(mapped.flatMap((m) => (m.cgId ? [m.cgId] : [])))];
    const vsCurrencies = [...new Set(mapped.map((m) => m.vsCurrency))];

    let cgPayload: Record<string, Record<string, number>> = {};
    let cgBatchError: string | undefined;

    if (cgIds.length > 0 && vsCurrencies.length > 0) {
      try {
        cgPayload = await withRetryAndTimeout(
          async (attemptSignal) => {
            const url = new URL("https://api.coingecko.com/api/v3/simple/price");
            url.searchParams.set("ids", cgIds.join(","));
            url.searchParams.set("vs_currencies", vsCurrencies.join(","));
            const res = await this.fetchFn(url.toString(), {
              method: "GET",
              headers: { Accept: "application/json" },
              signal: attemptSignal,
            });
            if (!res.ok) {
              throw new HttpStatusError(
                res.status,
                `CoinGecko HTTP ${res.status}`,
                parseRetryAfterMs(res.headers.get("Retry-After")),
              );
            }
            return (await res.json()) as Record<string, Record<string, number>>;
          },
          {
            timeoutMs: 8_000,
            maxRetries: 2,
            ...this.retryOptions,
            signal,
          },
        );
      } catch (error) {
        cgBatchError =
          error instanceof Error ? error.message : "CoinGecko request failed";
      }
    }

    for (const item of mapped) {
      const rawPrice = item.cgId
        ? cgPayload[item.cgId]?.[item.vsCurrency]
        : undefined;
      if (rawPrice !== undefined && rawPrice !== null) {
        try {
          const priceStr = parsePositiveDecimalString(
            rawPrice,
            `price(${item.target.ticker})`,
          );
          quotes.push({
            instrumentId: item.target.instrumentId,
            ticker: item.target.ticker,
            mic: item.target.mic,
            price: priceStr,
            currency: item.target.currency.toUpperCase(),
            provider: "coingecko",
            fetchedAt: this.now(),
          });
          continue;
        } catch (err) {
          unresolved.push({
            target: item.target,
            reason: err instanceof Error ? err.message : "Invalid CoinGecko price",
          });
          continue;
        }
      }
      unresolved.push({
        target: item.target,
        reason: cgBatchError ?? `CoinGecko missing quote for ${item.target.ticker}`,
      });
    }

    if (!this.enableBinanceFallback || unresolved.length === 0) {
      return {
        quotes,
        failures: unresolved.map((u) => ({
          instrumentId: u.target.instrumentId,
          ticker: u.target.ticker,
          error: u.reason ?? "Quote unavailable",
        })),
      };
    }

    const failures: Array<{ instrumentId: string; ticker: string; error: string }> = [];
    const fallbackSettled = await mapWithConcurrency(
      unresolved,
      4,
      async ({ target }) => {
        const base = extractBaseSymbol(target.ticker);
        const pair = toBinancePair(base, target.currency);
        const payload = await withRetryAndTimeout(
          async (attemptSignal) => {
            const url = `https://api.binance.com/api/v3/ticker/price?symbol=${encodeURIComponent(pair)}`;
            const res = await this.fetchFn(url, {
              method: "GET",
              headers: { Accept: "application/json" },
              signal: attemptSignal,
            });
            if (!res.ok) {
              throw new HttpStatusError(
                res.status,
                `Binance HTTP ${res.status}`,
                parseRetryAfterMs(res.headers.get("Retry-After")),
              );
            }
            return (await res.json()) as { symbol?: string; price?: string };
          },
          {
            timeoutMs: 8_000,
            maxRetries: 1,
            ...this.retryOptions,
            signal,
          },
        );

        const priceStr = parsePositiveDecimalString(
          payload.price,
          `binancePrice(${target.ticker})`,
        );
        return {
          instrumentId: target.instrumentId,
          ticker: target.ticker,
          mic: target.mic,
          price: priceStr,
          currency: target.currency.toUpperCase(),
          provider: "binance" as const,
          fetchedAt: this.now(),
        };
      },
    );

    fallbackSettled.forEach((outcome, index) => {
      const entry = unresolved[index];
      if (!entry) {
        return;
      }
      if (outcome.status === "fulfilled") {
        quotes.push(outcome.value);
      } else {
        const fallbackErr =
          outcome.reason instanceof Error
            ? outcome.reason.message
            : "Binance fallback failed";
        failures.push({
          instrumentId: entry.target.instrumentId,
          ticker: entry.target.ticker,
          error: entry.reason ? `${entry.reason}; ${fallbackErr}` : fallbackErr,
        });
      }
    });

    return { quotes, failures };
  }
}
