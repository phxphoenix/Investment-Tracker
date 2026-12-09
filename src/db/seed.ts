import "dotenv/config";
import path from "node:path";
import { createMigratorClient } from "./client";
import { instruments } from "./schema";

export const SEED_INSTRUMENTS = [
  {
    isin: "IE00B4L5Y983",
    ticker: "EUNL.DE",
    mic: "XETR",
    name: "iShares Core MSCI World UCITS ETF",
    assetClass: "ETF" as const,
    listingCountry: "DE",
    exposureRegion: "Developed World",
    currency: "EUR",
    isActive: true,
  },
  {
    isin: "IE00BKM4GZ66",
    ticker: "IS3N.DE",
    mic: "XETR",
    name: "iShares Core MSCI EM IMI UCITS ETF",
    assetClass: "ETF" as const,
    listingCountry: "DE",
    exposureRegion: "Emerging Markets",
    currency: "EUR",
    isActive: true,
  },
  {
    isin: "IE00B5BMR087",
    ticker: "SXR8.DE",
    mic: "XETR",
    name: "iShares Core S&P 500 UCITS ETF",
    assetClass: "ETF" as const,
    listingCountry: "DE",
    exposureRegion: "United States",
    currency: "EUR",
    isActive: true,
  },
  {
    isin: "PLOPTTC00011",
    ticker: "CDR.WA",
    mic: "XWAR",
    name: "CD PROJEKT S.A.",
    assetClass: "Stocks" as const,
    listingCountry: "PL",
    exposureRegion: "Poland",
    currency: "PLN",
    isActive: true,
  },
  {
    isin: "PLPKO0000016",
    ticker: "PKO.WA",
    mic: "XWAR",
    name: "Powszechna Kasa Oszczędności Bank Polski S.A.",
    assetClass: "Stocks" as const,
    listingCountry: "PL",
    exposureRegion: "Poland",
    currency: "PLN",
    isActive: true,
  },
  {
    isin: "US0378331005",
    ticker: "AAPL",
    mic: "XNAS",
    name: "Apple Inc.",
    assetClass: "Stocks" as const,
    listingCountry: "US",
    exposureRegion: "United States",
    currency: "USD",
    isActive: true,
  },
  {
    isin: "US5949181045",
    ticker: "MSFT",
    mic: "XNAS",
    name: "Microsoft Corporation",
    assetClass: "Stocks" as const,
    listingCountry: "US",
    exposureRegion: "United States",
    currency: "USD",
    isActive: true,
  },
  {
    isin: null,
    ticker: "BTC-USD",
    mic: "CRYPTO",
    name: "Bitcoin",
    assetClass: "Cryptocurrencies" as const,
    listingCountry: "GLOBAL",
    exposureRegion: "Global",
    currency: "USD",
    isActive: true,
  },
  {
    isin: null,
    ticker: "ETH-USD",
    mic: "CRYPTO",
    name: "Ethereum",
    assetClass: "Cryptocurrencies" as const,
    listingCountry: "GLOBAL",
    exposureRegion: "Global",
    currency: "USD",
    isActive: true,
  },
  {
    isin: "IE00B4ND3602",
    ticker: "EGLN.L",
    mic: "XLON",
    name: "iShares Physical Gold ETC",
    assetClass: "Commodities" as const,
    listingCountry: "GB",
    exposureRegion: "Global",
    currency: "USD",
    isActive: true,
  },
];

export async function seedGlobalInstruments(): Promise<void> {
  const { pool, db } = createMigratorClient();
  try {
    await db
      .insert(instruments)
      .values(SEED_INSTRUMENTS)
      .onConflictDoNothing({
        target: [instruments.ticker, instruments.mic],
      });
  } finally {
    await pool.end();
  }
}

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join("src", "db", "seed.ts"));

if (isDirectExecution) {
  seedGlobalInstruments()
    .then(() => {
      console.log("Seeded global instruments idempotently.");
    })
    .catch((err) => {
      console.error("Database seed failed:", err);
      process.exit(1);
    });
}
