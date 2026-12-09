import { afterEach, describe, expect, it, vi } from "vitest";
import type { FxRateAdapter, MarketDataAdapter, SyncTargetInstrument } from "@/contracts/market-data";
import * as syncRunner from "../sync-runner";
import { runMarketSync, type SyncStore } from "../sync-runner";
import { POST as internalSyncPost } from "@/app/api/internal/sync/route";

describe("Background Market Sync Worker & /api/internal/sync (AC-23, AC-24)", () => {
  const originalWorkerSecret = process.env.WORKER_SECRET;

  afterEach(() => {
    if (originalWorkerSecret === undefined) {
      delete process.env.WORKER_SECRET;
    } else {
      process.env.WORKER_SECRET = originalWorkerSecret;
    }
    vi.restoreAllMocks();
  });

  it("queries deduplicated active targets once, isolates partial failures, preserves stale prices on ERROR, and logs sync telemetry", async () => {
    const targets: SyncTargetInstrument[] = [
      {
        instrumentId: "inst-eunl",
        ticker: "EUNL.DE",
        mic: "XETR",
        assetClass: "ETF",
        currency: "EUR",
      },
      {
        instrumentId: "inst-eunl", // duplicate row if returned
        ticker: "EUNL.DE",
        mic: "XETR",
        assetClass: "ETF",
        currency: "EUR",
      },
      {
        instrumentId: "inst-fail",
        ticker: "FAIL.WA",
        mic: "XWAR",
        assetClass: "Stocks",
        currency: "PLN",
      },
      {
        instrumentId: "inst-btc",
        ticker: "BTC-USD",
        mic: "CRYPTO",
        assetClass: "Cryptocurrencies",
        currency: "USD",
      },
    ];

    const upsertedQuotes: Array<{ instrumentId: string; price: string }> = [];
    const errorMarked: Array<{ instrumentId: string; error: string }> = [];
    const upsertedFx: Array<{ currencyPair: string; rateDate: string; rate: string }> = [];
    const syncLogs: Array<{ provider: string; status: string; attempted: number; succeeded: number; failed: number }> = [];

    const store: SyncStore = {
      async getActiveSyncTargets() {
        return targets;
      },
      async upsertMarketPrice(quote) {
        upsertedQuotes.push({ instrumentId: quote.instrumentId, price: quote.price });
      },
      async markMarketPriceError(instrumentId, error) {
        errorMarked.push({ instrumentId, error });
      },
      async upsertFxRates(rates) {
        upsertedFx.push(...rates);
        return rates.length;
      },
      async insertSyncLog(entry) {
        syncLogs.push({
          provider: entry.provider,
          status: entry.status,
          attempted: entry.tickersAttempted,
          succeeded: entry.tickersSucceeded,
          failed: entry.tickersFailed,
        });
      },
    };

    const yahooAdapter: MarketDataAdapter = {
      name: "yahoo-finance2",
      supportsAssetClass: (ac) => ac === "ETF" || ac === "Stocks",
      async fetchQuotes(batch) {
        // Deduplicated: inst-eunl appears once, inst-fail appears once
        expect(batch).toHaveLength(2);
        return {
          quotes: [
            {
              instrumentId: "inst-eunl",
              ticker: "EUNL.DE",
              mic: "XETR",
              price: "105.25000000",
              currency: "EUR",
              provider: "yahoo-finance2",
              fetchedAt: new Date("2026-06-15T12:00:00Z"),
            },
          ],
          failures: [
            {
              instrumentId: "inst-fail",
              ticker: "FAIL.WA",
              error: "HTTP 503 Upstream timeout",
            },
          ],
        };
      },
    };

    const cryptoAdapter: MarketDataAdapter = {
      name: "coingecko",
      supportsAssetClass: (ac) => ac === "Cryptocurrencies",
      async fetchQuotes(batch) {
        expect(batch).toHaveLength(1);
        return {
          quotes: [
            {
              instrumentId: "inst-btc",
              ticker: "BTC-USD",
              mic: "CRYPTO",
              price: "96000.00000000",
              currency: "USD",
              provider: "coingecko",
              fetchedAt: new Date("2026-06-15T12:00:00Z"),
            },
          ],
          failures: [],
        };
      },
    };

    const fxCurrenciesQueried: string[] = [];
    const fxAdapter: FxRateAdapter = {
      async fetchRatesForDateRange(currency) {
        fxCurrenciesQueried.push(currency);
        return [
          {
            rateDate: "2026-06-15",
            rate: currency === "EUR" ? "4.31000000" : "3.85000000",
            source: "NBP_TABLE_A",
          },
        ];
      },
    };

    const summary = await runMarketSync({
      store,
      adapters: [yahooAdapter, cryptoAdapter],
      fxAdapter,
      now: new Date("2026-06-15T12:00:00Z"),
      force: true,
    });

    expect(summary.targetsCount).toBe(3); // deduplicated!
    expect(summary.quotesSucceeded).toBe(2);
    expect(summary.quotesFailed).toBe(1);
    expect(upsertedQuotes).toEqual([
      { instrumentId: "inst-eunl", price: "105.25000000" },
      { instrumentId: "inst-btc", price: "96000.00000000" },
    ]);
    expect(errorMarked).toEqual([
      { instrumentId: "inst-fail", error: "HTTP 503 Upstream timeout" },
    ]);

    // PLN is skipped; EUR and USD (plus standard base currencies) are synced
    expect(fxCurrenciesQueried).toContain("EUR");
    expect(fxCurrenciesQueried).toContain("USD");
    expect(fxCurrenciesQueried).not.toContain("PLN");
    expect(upsertedFx.length).toBeGreaterThanOrEqual(2);

    expect(syncLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: "yahoo-finance2",
          status: "PARTIAL",
          attempted: 2,
          succeeded: 1,
          failed: 1,
        }),
        expect.objectContaining({
          provider: "coingecko",
          status: "SUCCESS",
          attempted: 1,
          succeeded: 1,
          failed: 0,
        }),
        expect.objectContaining({
          provider: "nbp-table-a",
          status: "SUCCESS",
        }),
      ]),
    );
  });

  it("protects POST /api/internal/sync with WORKER_SECRET constant-time verification", async () => {
    process.env.WORKER_SECRET = "super-secret-worker-token-value-1234";

    const missingHeaderReq = new Request("http://localhost/api/internal/sync", {
      method: "POST",
    });
    const missingRes = await internalSyncPost(missingHeaderReq);
    expect(missingRes.status).toBe(401);

    const wrongHeaderReq = new Request("http://localhost/api/internal/sync", {
      method: "POST",
      headers: { Authorization: "Bearer wrong-secret" },
    });
    const wrongRes = await internalSyncPost(wrongHeaderReq);
    expect(wrongRes.status).toBe(401);

    const spy = vi.spyOn(syncRunner, "runMarketSync").mockResolvedValueOnce({
      skipped: false,
      targetsCount: 3,
      quotesSucceeded: 3,
      quotesFailed: 0,
      fxRatesUpserted: 4,
      logs: [],
    });

    const validReq = new Request("http://localhost/api/internal/sync", {
      method: "POST",
      headers: {
        Authorization: "Bearer super-secret-worker-token-value-1234",
      },
    });
    const okRes = await internalSyncPost(validReq);
    expect(okRes.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    const body = (await okRes.json()) as { targetsCount: number; quotesSucceeded: number };
    expect(body.targetsCount).toBe(3);
    expect(body.quotesSucceeded).toBe(3);

    // Also supports x-worker-secret header
    spy.mockResolvedValueOnce({
      skipped: false,
      targetsCount: 1,
      quotesSucceeded: 1,
      quotesFailed: 0,
      fxRatesUpserted: 0,
      logs: [],
    });
    const headerReq = new Request("http://localhost/api/internal/sync", {
      method: "POST",
      headers: {
        "x-worker-secret": "super-secret-worker-token-value-1234",
      },
    });
    const headerRes = await internalSyncPost(headerReq);
    expect(headerRes.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("skips POST /api/internal/sync cleanly when FF_BACKGROUND_SYNC_ENABLED=false (DEF-3)", async () => {
    process.env.WORKER_SECRET = "super-secret-worker-token-value-1234";
    const prevFlag = process.env.FF_BACKGROUND_SYNC_ENABLED;
    process.env.FF_BACKGROUND_SYNC_ENABLED = "false";

    try {
      const req = new Request("http://localhost/api/internal/sync", {
        method: "POST",
        headers: {
          Authorization: "Bearer super-secret-worker-token-value-1234",
        },
      });
      const res = await internalSyncPost(req);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { skipped: boolean; targetsCount: number };
      expect(body.skipped).toBe(true);
      expect(body.targetsCount).toBe(0);
    } finally {
      if (prevFlag === undefined) {
        delete process.env.FF_BACKGROUND_SYNC_ENABLED;
      } else {
        process.env.FF_BACKGROUND_SYNC_ENABLED = prevFlag;
      }
    }
  });
});
