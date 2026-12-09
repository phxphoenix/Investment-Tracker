import { describe, expect, it, vi } from "vitest";
import type { SyncTargetInstrument } from "@/contracts/market-data";
import { YahooFinanceAdapter } from "../yahoo-adapter";
import { CoinGeckoAdapter } from "../coingecko-adapter";
import { NbpFxAdapter } from "../nbp-adapter";
import { resolveFxFromRates } from "../fx-resolver";

describe("NBP FX Adapter & Weekend/Holiday Carry-Forward Resolver (AC-22)", () => {
  it("returns IDENTITY_PLN for PLN without consulting external rates", () => {
    const resolved = resolveFxFromRates("pln", "2026-06-14", []);
    expect(resolved).toEqual({
      currency: "PLN",
      requestedDate: "2026-06-14",
      resolvedRateDate: "2026-06-14",
      rateToPln: "1.00000000",
      source: "IDENTITY_PLN",
      isCarryForward: false,
    });
  });

  it("resolves exact weekday rate as NBP_TABLE_A and Saturday/Sunday/holiday via carry-forward as NBP_CARRY_FORWARD", () => {
    const rates = [
      { rateDate: "2026-06-11", rate: "4.01230000" }, // Thursday
      { rateDate: "2026-06-12", rate: "4.02500000" }, // Friday
      { rateDate: "2026-06-15", rate: "4.04000000" }, // Monday
    ];

    const friday = resolveFxFromRates("USD", "2026-06-12", rates);
    expect(friday.source).toBe("NBP_TABLE_A");
    expect(friday.isCarryForward).toBe(false);
    expect(friday.rateToPln).toBe("4.02500000");

    const sunday = resolveFxFromRates("USD", "2026-06-14", rates);
    expect(sunday).toEqual({
      currency: "USD",
      requestedDate: "2026-06-14",
      resolvedRateDate: "2026-06-12",
      rateToPln: "4.02500000",
      source: "NBP_CARRY_FORWARD",
      isCarryForward: true,
    });

    expect(() => resolveFxFromRates("USD", "2026-06-01", rates)).toThrowError(
      /No NBP Table A exchange rate/,
    );
  });

  it("chunks >93 day NBP queries, handles 404 holiday ranges gracefully, and retries transient 503", async () => {
    let callCount = 0;
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      callCount += 1;
      const url = String(input);
      if (callCount === 1) {
        return new Response("Service Unavailable", { status: 503 });
      }
      if (url.includes("2026-01-01/2026-04-03")) {
        return Response.json({
          table: "A",
          currency: "dolar amerykański",
          code: "USD",
          rates: [{ no: "001/A/NBP/2026", effectiveDate: "2026-01-02", mid: 4.1234 }],
        });
      }
      // Second chunk returns 404 (no NBP publications in range)
      return new Response("404 NotFound - Brak danych", { status: 404 });
    }) as unknown as typeof fetch;

    const adapter = new NbpFxAdapter({
      fetchFn: mockFetch,
      retryOptions: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
    });

    const rates = await adapter.fetchRatesForDateRange("USD", "2026-01-01", "2026-05-15");
    expect(rates).toEqual([
      { rateDate: "2026-01-02", rate: "4.12340000", source: "NBP_TABLE_A" },
    ]);
    // 1st failed with 503 + 2nd succeeded for chunk 1 + 3rd 404 for chunk 2
    expect(callCount).toBe(3);
  });
});

describe("Market Data Adapters — Batching, Resilience & Partial-Failure Isolation (AC-23, AC-24)", () => {
  it("YahooFinanceAdapter deduplicates targets, handles GBp->GBP scaling, and isolates per-ticker failures", async () => {
    const targets: SyncTargetInstrument[] = [
      {
        instrumentId: "inst-1",
        ticker: "EUNL.DE",
        mic: "XETR",
        assetClass: "ETF",
        currency: "EUR",
      },
      {
        instrumentId: "inst-1", // duplicate target should be fetched once
        ticker: "EUNL.DE",
        mic: "XETR",
        assetClass: "ETF",
        currency: "EUR",
      },
      {
        instrumentId: "inst-2",
        ticker: "BAD.XX",
        mic: "XETR",
        assetClass: "Stocks",
        currency: "EUR",
      },
      {
        instrumentId: "inst-3",
        ticker: "VWRL.L",
        mic: "XLON",
        assetClass: "ETF",
        currency: "GBP",
      },
    ];

    const quoteCalls: string[] = [];
    const adapter = new YahooFinanceAdapter({
      retryOptions: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 5 },
      quoteClient: {
        async quote(symbol) {
          quoteCalls.push(symbol);
          if (symbol === "EUNL.DE") {
            return { regularMarketPrice: 102.345, currency: "EUR" };
          }
          if (symbol === "BAD.XX") {
            const err = new Error("Not found") as Error & { status?: number };
            err.status = 404;
            throw err;
          }
          if (symbol === "VWRL.L") {
            return { regularMarketPrice: 9850, currency: "GBp" };
          }
          return null;
        },
      },
    });

    expect(adapter.supportsAssetClass("ETF")).toBe(true);
    expect(adapter.supportsAssetClass("Cryptocurrencies")).toBe(false);

    const res = await adapter.fetchQuotes(targets);
    expect(quoteCalls).toEqual(["EUNL.DE", "BAD.XX", "VWRL.L"]);
    expect(res.quotes).toHaveLength(2);
    expect(res.quotes.find((q) => q.instrumentId === "inst-1")?.price).toBe(
      "102.34500000",
    );
    // 9850 GBp -> 98.50 GBP
    const vwrl = res.quotes.find((q) => q.instrumentId === "inst-3")!;
    expect(vwrl.price).toBe("98.50000000");
    expect(vwrl.currency).toBe("GBP");

    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]?.instrumentId).toBe("inst-2");
  });

  it("CoinGeckoAdapter batches multiple cryptos in one HTTP request, retries 429, and falls back to Binance per ticker", async () => {
    const targets: SyncTargetInstrument[] = [
      {
        instrumentId: "btc-id",
        ticker: "BTC-USD",
        mic: "CRYPTO",
        assetClass: "Cryptocurrencies",
        currency: "USD",
      },
      {
        instrumentId: "eth-id",
        ticker: "ETH-USD",
        mic: "CRYPTO",
        assetClass: "Cryptocurrencies",
        currency: "USD",
      },
      {
        instrumentId: "unknown-id",
        ticker: "NOPE-USD",
        mic: "CRYPTO",
        assetClass: "Cryptocurrencies",
        currency: "USD",
      },
    ];

    let cgCalls = 0;
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("api.coingecko.com")) {
        cgCalls += 1;
        if (cgCalls === 1) {
          return new Response("Rate limited", {
            status: 429,
            headers: { "Retry-After": "0" },
          });
        }
        // Return BTC from CoinGecko, omit ETH so Binance fallback exercises
        return Response.json({
          bitcoin: { usd: 95123.45 },
        });
      }
      if (url.includes("api.binance.com") && url.includes("ETHUSDT")) {
        return Response.json({ symbol: "ETHUSDT", price: "3456.78000000" });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const adapter = new CoinGeckoAdapter({
      fetchFn: mockFetch,
      retryOptions: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
    });

    expect(adapter.supportsAssetClass("Cryptocurrencies")).toBe(true);
    expect(adapter.supportsAssetClass("Stocks")).toBe(false);

    const res = await adapter.fetchQuotes(targets);
    expect(cgCalls).toBe(2); // 1 batch call retried once (not per-ticker!)
    expect(res.quotes).toHaveLength(2);

    const btc = res.quotes.find((q) => q.instrumentId === "btc-id")!;
    expect(btc.provider).toBe("coingecko");
    expect(btc.price).toBe("95123.45000000");

    const eth = res.quotes.find((q) => q.instrumentId === "eth-id")!;
    expect(eth.provider).toBe("binance");
    expect(eth.price).toBe("3456.78000000");

    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]?.instrumentId).toBe("unknown-id");
  });
});
