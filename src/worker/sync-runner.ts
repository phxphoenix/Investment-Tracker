import { eq, sql } from "drizzle-orm";
import type { AssetClass } from "@/contracts/instruments";
import type {
  FxRateAdapter,
  MarketDataAdapter,
  MarketQuote,
  SyncTargetInstrument,
} from "@/contracts/market-data";
import { getDb, getWorkerDb, type AppDatabase } from "@/db";
import { fxRates, marketPrices, marketSyncLogs } from "@/db/schema";
import {
  CoinGeckoAdapter,
  NbpFxAdapter,
  YahooFinanceAdapter,
} from "@/features/market-data";
import { getFeatureFlags } from "@/lib/feature-flags";
import { logger } from "@/lib/logger";
import { appMetrics, withSpan } from "@/lib/telemetry";

export interface SyncLogInput {
  provider: string;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  tickersAttempted: number;
  tickersSucceeded: number;
  tickersFailed: number;
  errorSummary: string | null;
  startedAt: Date;
  finishedAt: Date;
}

export interface FxRateUpsertRow {
  currencyPair: string;
  rateDate: string;
  rate: string;
  source: "NBP_TABLE_A";
}

export interface SyncStore {
  getActiveSyncTargets(): Promise<SyncTargetInstrument[]>;
  upsertMarketPrice(quote: MarketQuote): Promise<void>;
  markMarketPriceError(instrumentId: string, error: string): Promise<void>;
  upsertFxRates(rates: readonly FxRateUpsertRow[]): Promise<number>;
  insertSyncLog(entry: SyncLogInput): Promise<void>;
}

interface RawSyncTargetRow {
  instrument_id: string;
  ticker: string;
  mic: string;
  asset_class: AssetClass;
  currency: string;
}

/**
 * Creates a PostgreSQL-backed SyncStore using the least-privilege app_worker
 * database executor (zero tenant table or PII access).
 */
export function createPgSyncStore(db: AppDatabase): SyncStore {
  return {
    async getActiveSyncTargets() {
      const result = await db.execute(
        sql`SELECT instrument_id, ticker, mic, asset_class, currency FROM get_active_sync_targets()`,
      );
      const rows = (result.rows ?? []) as unknown as RawSyncTargetRow[];
      return rows.map((row) => ({
        instrumentId: row.instrument_id,
        ticker: row.ticker,
        mic: row.mic,
        assetClass: row.asset_class,
        currency: row.currency.trim().toUpperCase(),
      }));
    },

    async upsertMarketPrice(quote) {
      await db
        .insert(marketPrices)
        .values({
          instrumentId: quote.instrumentId,
          price: quote.price,
          currency: quote.currency,
          provider: quote.provider,
          status: "FRESH",
          fetchedAt: quote.fetchedAt,
          lastError: null,
        })
        .onConflictDoUpdate({
          target: marketPrices.instrumentId,
          set: {
            price: quote.price,
            currency: quote.currency,
            provider: quote.provider,
            status: "FRESH",
            fetchedAt: quote.fetchedAt,
            lastError: null,
          },
        });
    },

    async markMarketPriceError(instrumentId, error) {
      // Preserve last known cached price & fetchedAt for stale fallback (AC-24)
      await db
        .update(marketPrices)
        .set({
          status: "ERROR",
          lastError: error.slice(0, 500),
        })
        .where(eq(marketPrices.instrumentId, instrumentId));
    },

    async upsertFxRates(rates) {
      if (rates.length === 0) {
        return 0;
      }
      await db
        .insert(fxRates)
        .values(
          rates.map((r) => ({
            currencyPair: r.currencyPair,
            rateDate: r.rateDate,
            rate: r.rate,
            source: r.source,
          })),
        )
        .onConflictDoNothing({
          target: [fxRates.currencyPair, fxRates.rateDate],
        });
      return rates.length;
    },

    async insertSyncLog(entry) {
      await db.insert(marketSyncLogs).values({
        provider: entry.provider,
        status: entry.status,
        tickersAttempted: entry.tickersAttempted,
        tickersSucceeded: entry.tickersSucceeded,
        tickersFailed: entry.tickersFailed,
        errorSummary: entry.errorSummary,
        startedAt: entry.startedAt,
        finishedAt: entry.finishedAt,
      });
    },
  };
}

export interface SyncRunOptions {
  store?: SyncStore;
  adapters?: MarketDataAdapter[];
  fxAdapter?: FxRateAdapter;
  now?: Date;
  fxLookbackDays?: number;
  force?: boolean;
  signal?: AbortSignal;
}

export interface SyncRunResult {
  skipped: boolean;
  targetsCount: number;
  quotesSucceeded: number;
  quotesFailed: number;
  fxRatesUpserted: number;
  logs: SyncLogInput[];
}

const DEFAULT_FX_CURRENCIES = ["EUR", "USD", "GBP", "CHF"] as const;

function shiftUtcDateIso(now: Date, deltaDays: number): string {
  const copy = new Date(now.getTime());
  copy.setUTCDate(copy.getUTCDate() + deltaDays);
  return copy.toISOString().slice(0, 10);
}

function deduplicateSyncTargets(
  targets: readonly SyncTargetInstrument[],
): SyncTargetInstrument[] {
  const byKey = new Map<string, SyncTargetInstrument>();
  for (const target of targets) {
    if (!byKey.has(target.instrumentId)) {
      byKey.set(target.instrumentId, target);
    }
  }
  return [...byKey.values()];
}

function deriveSyncStatus(
  attempted: number,
  succeeded: number,
  failed: number,
): "SUCCESS" | "PARTIAL" | "FAILED" {
  if (attempted === 0 || failed === 0) {
    return "SUCCESS";
  }
  if (succeeded > 0) {
    return "PARTIAL";
  }
  return "FAILED";
}

function resolveDefaultStore(): SyncStore {
  const db = process.env.WORKER_DATABASE_URL ? getWorkerDb() : getDb();
  return createPgSyncStore(db);
}

/**
 * Executes a single centralized market quote & NBP Table A FX sync cycle.
 * Queries active instruments once via get_active_sync_targets(), isolates
 * per-ticker and per-provider failures, and writes telemetry to market_sync_logs.
 */
export async function runMarketSync(
  options?: SyncRunOptions,
): Promise<SyncRunResult> {
  const flags = getFeatureFlags();
  if (!options?.force && !flags.backgroundSyncEnabled) {
    logger.info("Background market sync skipped via FF_BACKGROUND_SYNC_ENABLED");
    return {
      skipped: true,
      targetsCount: 0,
      quotesSucceeded: 0,
      quotesFailed: 0,
      fxRatesUpserted: 0,
      logs: [],
    };
  }

  return withSpan("worker.market_sync", {}, async () => {
    const now = options?.now ?? new Date();
    const store = options?.store ?? resolveDefaultStore();
    const adapters = options?.adapters ?? [
      new YahooFinanceAdapter(),
      new CoinGeckoAdapter(),
    ];
    const fxAdapter = options?.fxAdapter ?? new NbpFxAdapter();

    const rawTargets = await store.getActiveSyncTargets();
    const uniqueTargets = deduplicateSyncTargets(rawTargets);

    let quotesSucceeded = 0;
    let quotesFailed = 0;
    const logs: SyncLogInput[] = [];

    // 1. Sync market quotes per adapter (Stocks/ETFs via Yahoo, Crypto via CoinGecko/Binance)
    for (const adapter of adapters) {
      const batch = uniqueTargets.filter(
        (t) => t.assetClass !== "Cash" && adapter.supportsAssetClass(t.assetClass),
      );
      if (batch.length === 0) {
        continue;
      }

      const startedAt = new Date();
      try {
        const result = await adapter.fetchQuotes(batch, options?.signal);

        for (const quote of result.quotes) {
          await store.upsertMarketPrice(quote);
        }
        for (const failure of result.failures) {
          await store.markMarketPriceError(failure.instrumentId, failure.error);
        }

        const succeeded = result.quotes.length;
        const failed = result.failures.length;
        quotesSucceeded += succeeded;
        quotesFailed += failed;

        if (succeeded > 0) {
          appMetrics.marketSyncTickersSucceeded.add(succeeded, {
            provider: adapter.name,
          });
        }
        if (failed > 0) {
          appMetrics.marketSyncTickersFailed.add(failed, {
            provider: adapter.name,
          });
        }

        const errorSummary =
          failed > 0
            ? result.failures
                .slice(0, 5)
                .map((f) => `${f.ticker}: ${f.error}`)
                .join("; ")
                .slice(0, 500)
            : null;

        const logEntry: SyncLogInput = {
          provider: adapter.name,
          status: deriveSyncStatus(batch.length, succeeded, failed),
          tickersAttempted: batch.length,
          tickersSucceeded: succeeded,
          tickersFailed: failed,
          errorSummary,
          startedAt,
          finishedAt: new Date(),
        };
        await store.insertSyncLog(logEntry);
        logs.push(logEntry);
      } catch (error) {
        const errMsg =
          error instanceof Error ? error.message : "Adapter fatal error";
        for (const item of batch) {
          await store.markMarketPriceError(item.instrumentId, errMsg);
        }
        quotesFailed += batch.length;
        appMetrics.marketSyncTickersFailed.add(batch.length, {
          provider: adapter.name,
        });

        const logEntry: SyncLogInput = {
          provider: adapter.name,
          status: "FAILED",
          tickersAttempted: batch.length,
          tickersSucceeded: 0,
          tickersFailed: batch.length,
          errorSummary: errMsg.slice(0, 500),
          startedAt,
          finishedAt: new Date(),
        };
        await store.insertSyncLog(logEntry);
        logs.push(logEntry);
      }
    }

    // 2. Sync NBP Table A FX rates for active non-PLN currencies + core pairs
    const currencies = new Set<string>(DEFAULT_FX_CURRENCIES);
    for (const target of uniqueTargets) {
      const code = target.currency.trim().toUpperCase();
      if (code && code !== "PLN") {
        currencies.add(code);
      }
    }

    const fxStartedAt = new Date();
    const endDate = now.toISOString().slice(0, 10);
    const startDate = shiftUtcDateIso(now, -(options?.fxLookbackDays ?? 10));

    let fxRatesUpserted = 0;
    let fxSucceeded = 0;
    let fxFailed = 0;
    const fxErrors: string[] = [];

    await withSpan(
      "worker.nbp_fx_sync",
      { currenciesCount: currencies.size },
      async () => {
        for (const currency of [...currencies].sort()) {
          try {
            const fetched = await fxAdapter.fetchRatesForDateRange(
              currency,
              startDate,
              endDate,
              options?.signal,
            );
            if (fetched.length > 0) {
              const inserted = await store.upsertFxRates(
                fetched.map((r) => ({
                  currencyPair: `${currency}/PLN`,
                  rateDate: r.rateDate,
                  rate: r.rate,
                  source: r.source,
                })),
              );
              fxRatesUpserted += inserted;
            }
            fxSucceeded += 1;
          } catch (error) {
            fxFailed += 1;
            fxErrors.push(
              `${currency}: ${error instanceof Error ? error.message : "NBP sync failed"}`,
            );
          }
        }
      },
    );

    const fxLog: SyncLogInput = {
      provider: "nbp-table-a",
      status: deriveSyncStatus(currencies.size, fxSucceeded, fxFailed),
      tickersAttempted: currencies.size,
      tickersSucceeded: fxSucceeded,
      tickersFailed: fxFailed,
      errorSummary:
        fxErrors.length > 0 ? fxErrors.join("; ").slice(0, 500) : null,
      startedAt: fxStartedAt,
      finishedAt: new Date(),
    };
    await store.insertSyncLog(fxLog);
    logs.push(fxLog);

    appMetrics.marketStaleInstrumentsCount.add(quotesFailed, {
      targetsCount: uniqueTargets.length,
    });

    logger.info(
      {
        targetsCount: uniqueTargets.length,
        quotesSucceeded,
        quotesFailed,
        fxRatesUpserted,
      },
      "Completed market data and FX sync cycle",
    );

    return {
      skipped: false,
      targetsCount: uniqueTargets.length,
      quotesSucceeded,
      quotesFailed,
      fxRatesUpserted,
      logs,
    };
  });
}
