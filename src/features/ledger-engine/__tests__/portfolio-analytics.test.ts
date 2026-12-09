import { describe, expect, it } from "vitest";
import { d } from "@/lib/decimal";
import {
  buildPortfolioSummary,
  type PortfolioInstrumentMetadata,
  type PortfolioMarketSnapshot,
} from "../portfolio-analytics";
import type { LedgerTransactionInput } from "../wac-replay";

const ACC_XTB = "11111111-1111-4111-8111-111111111111";
const ACC_CRYPTO = "22222222-2222-4222-8222-222222222222";

const INST_EUNL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INST_AAPL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INST_BTC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INST_CDR = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const instrumentsMap = new Map<string, PortfolioInstrumentMetadata>([
  [
    INST_EUNL,
    {
      instrumentId: INST_EUNL,
      isin: "IE00B4L5Y983",
      ticker: "EUNL.DE",
      mic: "XETR",
      name: "iShares Core MSCI World",
      defaultAssetClass: "ETF",
      listingCountry: "DE",
      defaultExposureRegion: "Developed World",
      currency: "EUR",
      effectiveAssetClass: "ETF",
      effectiveExposureRegion: "Global Equity",
      tags: ["retirement", "core"],
    },
  ],
  [
    INST_AAPL,
    {
      instrumentId: INST_AAPL,
      isin: "US0378331005",
      ticker: "AAPL",
      mic: "XNAS",
      name: "Apple Inc.",
      defaultAssetClass: "Stocks",
      listingCountry: "US",
      defaultExposureRegion: "United States",
      currency: "USD",
      effectiveAssetClass: "Stocks",
      effectiveExposureRegion: "United States",
      tags: ["tech"],
    },
  ],
  [
    INST_BTC,
    {
      instrumentId: INST_BTC,
      isin: null,
      ticker: "BTC-USD",
      mic: "CRYPTO",
      name: "Bitcoin",
      defaultAssetClass: "Cryptocurrencies",
      listingCountry: "GLOBAL",
      defaultExposureRegion: "Global",
      currency: "USD",
      effectiveAssetClass: "Cryptocurrencies",
      effectiveExposureRegion: "Global",
      tags: ["crypto"],
    },
  ],
  [
    INST_CDR,
    {
      instrumentId: INST_CDR,
      isin: "PLOPTTC00011",
      ticker: "CDR.WA",
      mic: "XWAR",
      name: "CD PROJEKT S.A.",
      defaultAssetClass: "Stocks",
      listingCountry: "PL",
      defaultExposureRegion: "Poland",
      currency: "PLN",
      effectiveAssetClass: "Stocks",
      effectiveExposureRegion: "Poland",
      tags: [],
    },
  ],
]);

const now = new Date("2026-06-15T12:00:00Z");

const marketSnapshot: PortfolioMarketSnapshot = {
  now,
  staleThresholdMinutes: 90,
  pricesByInstrumentId: new Map([
    [
      INST_EUNL,
      {
        price: "105.00000000",
        currency: "EUR",
        fetchedAt: new Date("2026-06-15T11:30:00Z"),
        status: "FRESH",
      },
    ],
    [
      INST_AAPL,
      {
        price: "220.00000000",
        currency: "USD",
        fetchedAt: new Date("2026-06-15T08:00:00Z"), // 240m old -> STALE
        status: "ERROR",
      },
    ],
    [
      INST_BTC,
      {
        price: "300000.00000000",
        currency: "USD",
        fetchedAt: new Date("2026-06-15T11:45:00Z"),
        status: "FRESH",
      },
    ],
    [
      INST_CDR,
      {
        price: "160.00000000",
        currency: "PLN",
        fetchedAt: new Date("2026-06-15T11:50:00Z"),
        status: "FRESH",
      },
    ],
  ]),
  fxToPlnByCurrency: new Map([
    ["EUR", { rate: "4.30000000", rateDate: "2026-06-15" }],
    ["USD", { rate: "3.80000000", rateDate: "2026-06-15" }],
  ]),
};

const sampleTxs: LedgerTransactionInput[] = [
  {
    id: "tx-1",
    accountId: ACC_XTB,
    accountName: "XTB",
    instrumentId: INST_EUNL,
    type: "BUY",
    executedAt: "2026-01-10T10:00:00Z",
    quantity: "10",
    unitPrice: "100.00",
    currency: "EUR",
    fxRateToPln: "4.20",
    fee: "0",
  },
  {
    id: "tx-2",
    accountId: ACC_XTB,
    accountName: "XTB",
    instrumentId: INST_AAPL,
    type: "BUY",
    executedAt: "2026-02-10T10:00:00Z",
    quantity: "5",
    unitPrice: "200.00",
    currency: "USD",
    fxRateToPln: "4.00",
    fee: "0",
  },
  {
    id: "tx-3",
    accountId: ACC_CRYPTO,
    accountName: "Crypto Wallet",
    instrumentId: INST_BTC,
    type: "BUY",
    executedAt: "2026-03-10T10:00:00Z",
    quantity: "0.01000000",
    unitPrice: "250000.00",
    currency: "USD",
    fxRateToPln: "4.00",
    fee: "0",
  },
  {
    id: "tx-4",
    accountId: ACC_XTB,
    accountName: "XTB",
    instrumentId: INST_CDR,
    type: "BUY",
    executedAt: "2026-04-01T10:00:00Z",
    quantity: "10",
    unitPrice: "150.00",
    currency: "PLN",
    fxRateToPln: "1.00",
    fee: "0",
  },
  {
    id: "tx-5",
    accountId: ACC_XTB,
    accountName: "XTB",
    instrumentId: INST_CDR,
    type: "SELL",
    executedAt: "2026-05-01T10:00:00Z",
    quantity: "10",
    unitPrice: "170.00",
    currency: "PLN",
    fxRateToPln: "1.00",
    fee: "5.00",
  },
];

describe("Portfolio Analytics & Multi-Dimensional Filtering (AC-5, AC-17, AC-18, AC-19, AC-20, AC-24)", () => {
  it("computes full portfolio summary, Price+FX algebraic identity, realized closed position, and stale quote fallback", () => {
    const summary = buildPortfolioSummary({
      transactions: sampleTxs,
      instrumentsById: instrumentsMap,
      market: marketSnapshot,
    });

    // Open holdings: EUNL, AAPL (stale!), BTC; CDR is closed (realized P&L = 195.00 PLN)
    expect(summary.holdings).toHaveLength(3);
    expect(summary.staleTickersCount).toBe(1);
    expect(summary.staleTickers[0]?.ticker).toBe("AAPL");

    // AAPL still uses cached 220 USD price despite ERROR/stale status (AC-24)
    const aapl = summary.holdings.find((h) => h.ticker === "AAPL")!;
    expect(aapl.isStale).toBe(true);
    expect(aapl.marketValueNative).toBe("1100.00");
    expect(aapl.marketValuePln).toBe("4180.00");

    // Realized P&L from closed CDR.WA: 1700 - 5 - 1500 = 195.00 PLN
    expect(summary.realizedCapitalPnlPln).toBe("195.00");
    expect(summary.realizedTotalPln).toBe("195.00");

    // Price Return + FX Impact === Total Unrealized PLN (within <= 0.01)
    const diff = d(summary.unrealizedPriceReturnPln)
      .plus(summary.unrealizedFxImpactPln)
      .minus(summary.unrealizedTotalPln)
      .abs();
    expect(diff.lte("0.01")).toBe(true);

    // Asset class allocations sum to 100.00%
    const assetWeightSum = summary.allocations.byAssetClass.reduce(
      (acc, b) => acc.plus(b.weightPct),
      d("0"),
    );
    expect(assetWeightSum.minus("100").abs().lte("0.05")).toBe(true);
  });

  it("recalculates holdings, KPIs, and allocations when filtering by tag, exposureRegion, accountId, or assetClass (AC-20)", () => {
    const tagFiltered = buildPortfolioSummary({
      transactions: sampleTxs,
      instrumentsById: instrumentsMap,
      market: marketSnapshot,
      query: { tag: "retirement" },
    });

    expect(tagFiltered.holdings).toHaveLength(1);
    expect(tagFiltered.holdings[0]?.ticker).toBe("EUNL.DE");
    // 10 * 105 EUR * 4.30 = 4515.00 PLN
    expect(tagFiltered.totalValuePln).toBe("4515.00");
    expect(tagFiltered.allocations.byAssetClass).toEqual([
      { key: "ETF", label: "ETF", valuePln: "4515.00", weightPct: "100.00" },
    ]);

    const accountFiltered = buildPortfolioSummary({
      transactions: sampleTxs,
      instrumentsById: instrumentsMap,
      market: marketSnapshot,
      query: { accountId: ACC_CRYPTO },
    });

    expect(accountFiltered.holdings).toHaveLength(1);
    expect(accountFiltered.holdings[0]?.ticker).toBe("BTC-USD");
    expect(accountFiltered.realizedCapitalPnlPln).toBe("0.00");

    const regionFiltered = buildPortfolioSummary({
      transactions: sampleTxs,
      instrumentsById: instrumentsMap,
      market: marketSnapshot,
      query: { exposureRegion: "United States" },
    });
    expect(regionFiltered.holdings).toHaveLength(1);
    expect(regionFiltered.holdings[0]?.ticker).toBe("AAPL");

    // Missing price entry renders holding cleanly with null valuation and stale flag
    const missingPriceSummary = buildPortfolioSummary({
      transactions: sampleTxs,
      instrumentsById: instrumentsMap,
      market: {
        now,
        staleThresholdMinutes: 90,
        pricesByInstrumentId: new Map(),
        fxToPlnByCurrency: marketSnapshot.fxToPlnByCurrency,
      },
    });
    expect(missingPriceSummary.holdings).toHaveLength(3);
    expect(missingPriceSummary.holdings[0]?.marketValuePln).toBeNull();
    expect(missingPriceSummary.staleTickersCount).toBe(3);
  });

  it("handles 5,000 ledger transactions cleanly under 500ms performance budget", () => {
    const bulkTxs: LedgerTransactionInput[] = [];
    for (let i = 0; i < 5000; i += 1) {
      bulkTxs.push({
        id: `bulk-${i}`,
        accountId: ACC_XTB,
        accountName: "XTB",
        instrumentId: INST_EUNL,
        type: "BUY",
        executedAt: new Date(Date.UTC(2025, 0, 1, 0, 0, i)).toISOString(),
        quantity: "0.01000000",
        unitPrice: "100.00000000",
        currency: "EUR",
        fxRateToPln: "4.25000000",
        fee: "0.10000000",
      });
    }

    const start = performance.now();
    const summary = buildPortfolioSummary({
      transactions: bulkTxs,
      instrumentsById: instrumentsMap,
      market: marketSnapshot,
    });
    const elapsedMs = performance.now() - start;

    expect(summary.holdings[0]?.heldQuantity).toBe("50.00000000");
    expect(elapsedMs).toBeLessThan(500);
  });
});
