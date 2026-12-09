import { desc, eq, inArray } from "drizzle-orm";
import type { PortfolioSummaryDto, PortfolioSummaryQuery } from "@/contracts/portfolio";
import { withTenantTransaction, withTenantTransactionOn, type AppDatabase } from "@/db";
import {
  brokerAccounts,
  fxRates,
  instruments,
  instrumentTags,
  marketPrices,
  transactions,
  userInstrumentOverrides,
  userTags,
} from "@/db/schema";
import { getServerEnv } from "@/lib/env";
import {
  buildPortfolioSummary,
  type CachedFxRate,
  type CachedMarketPrice,
  type PortfolioInstrumentMetadata,
} from "./portfolio-analytics";
import type { LedgerTransactionInput } from "./wac-replay";

export interface ComputePortfolioSummaryOptions {
  executor?: AppDatabase;
  now?: Date;
  staleThresholdMinutes?: number;
}

/**
 * Loads tenant-isolated transactions, overrides, tags, and cached market/FX rates
 * strictly inside withTenantTransaction(userId) and computes the full portfolio summary.
 */
export async function computePortfolioSummaryForUser(
  userId: string,
  query?: PortfolioSummaryQuery,
  options?: ComputePortfolioSummaryOptions,
): Promise<PortfolioSummaryDto> {
  const env = getServerEnv();
  const now = options?.now ?? new Date();
  const staleThresholdMinutes =
    options?.staleThresholdMinutes ?? env.STALE_QUOTE_MINUTES;

  const runner = async (
    tx: Parameters<Parameters<typeof withTenantTransaction>[1]>[0],
  ): Promise<PortfolioSummaryDto> => {
    const [txRows, accountRows, overrideRows, tagRows] = await Promise.all([
      tx
        .select({
          id: transactions.id,
          accountId: transactions.accountId,
          instrumentId: transactions.instrumentId,
          type: transactions.type,
          executedAt: transactions.executedAt,
          createdAt: transactions.createdAt,
          quantity: transactions.quantity,
          unitPrice: transactions.unitPrice,
          currency: transactions.currency,
          fxRateToPln: transactions.fxRateToPln,
          fee: transactions.fee,
          splitRatio: transactions.splitRatio,
        })
        .from(transactions)
        .where(eq(transactions.userId, userId)),
      tx
        .select({
          id: brokerAccounts.id,
          name: brokerAccounts.name,
        })
        .from(brokerAccounts)
        .where(eq(brokerAccounts.userId, userId)),
      tx
        .select({
          instrumentId: userInstrumentOverrides.instrumentId,
          assetClassOverride: userInstrumentOverrides.assetClassOverride,
          exposureRegionOverride: userInstrumentOverrides.exposureRegionOverride,
        })
        .from(userInstrumentOverrides)
        .where(eq(userInstrumentOverrides.userId, userId)),
      tx
        .select({
          instrumentId: instrumentTags.instrumentId,
          tagName: userTags.name,
        })
        .from(instrumentTags)
        .innerJoin(userTags, eq(instrumentTags.tagId, userTags.id))
        .where(eq(instrumentTags.userId, userId)),
    ]);

    const accountNamesById = new Map<string, string>(
      accountRows.map((a) => [a.id, a.name]),
    );

    const uniqueInstrumentIds = [...new Set(txRows.map((row) => row.instrumentId))];
    if (uniqueInstrumentIds.length === 0) {
      return buildPortfolioSummary({
        transactions: [],
        instrumentsById: new Map(),
        accountNamesById,
        market: {
          now,
          staleThresholdMinutes,
          pricesByInstrumentId: new Map(),
          fxToPlnByCurrency: new Map(),
        },
        query,
      });
    }

    const [instrumentRows, priceRows, fxRows] = await Promise.all([
      tx
        .select()
        .from(instruments)
        .where(inArray(instruments.id, uniqueInstrumentIds)),
      tx
        .select()
        .from(marketPrices)
        .where(inArray(marketPrices.instrumentId, uniqueInstrumentIds)),
      tx
        .select({
          currencyPair: fxRates.currencyPair,
          rateDate: fxRates.rateDate,
          rate: fxRates.rate,
        })
        .from(fxRates)
        .orderBy(desc(fxRates.rateDate)),
    ]);

    const overridesByInst = new Map(
      overrideRows.map((o) => [o.instrumentId, o]),
    );
    const tagsByInst = new Map<string, string[]>();
    for (const row of tagRows) {
      const list = tagsByInst.get(row.instrumentId) ?? [];
      list.push(row.tagName);
      tagsByInst.set(row.instrumentId, list);
    }

    const instrumentsById = new Map<string, PortfolioInstrumentMetadata>();
    for (const inst of instrumentRows) {
      const ov = overridesByInst.get(inst.id);
      const tags = (tagsByInst.get(inst.id) ?? []).sort((a, b) =>
        a.localeCompare(b),
      );
      instrumentsById.set(inst.id, {
        instrumentId: inst.id,
        isin: inst.isin,
        ticker: inst.ticker,
        mic: inst.mic,
        name: inst.name,
        defaultAssetClass: inst.assetClass,
        listingCountry: inst.listingCountry,
        defaultExposureRegion: inst.exposureRegion,
        currency: inst.currency,
        effectiveAssetClass: ov?.assetClassOverride ?? inst.assetClass,
        effectiveExposureRegion:
          ov?.exposureRegionOverride ?? inst.exposureRegion,
        tags,
      });
    }

    const pricesByInstrumentId = new Map<string, CachedMarketPrice>();
    for (const row of priceRows) {
      pricesByInstrumentId.set(row.instrumentId, {
        price: row.price,
        currency: row.currency,
        fetchedAt: row.fetchedAt,
        status: row.status,
      });
    }

    const fxToPlnByCurrency = new Map<string, CachedFxRate>();
    for (const row of fxRows) {
      const [base, quote] = row.currencyPair.split("/");
      if (base && quote === "PLN" && !fxToPlnByCurrency.has(base)) {
        fxToPlnByCurrency.set(base, {
          rate: row.rate,
          rateDate: row.rateDate,
        });
      }
    }

    const ledgerInputs: LedgerTransactionInput[] = txRows.map((row) => ({
      id: row.id,
      accountId: row.accountId,
      accountName: accountNamesById.get(row.accountId) ?? "",
      instrumentId: row.instrumentId,
      type: row.type,
      executedAt: row.executedAt,
      createdAt: row.createdAt,
      quantity: row.quantity,
      unitPrice: row.unitPrice,
      currency: row.currency,
      fxRateToPln: row.fxRateToPln,
      fee: row.fee,
      splitRatio: row.splitRatio,
    }));

    return buildPortfolioSummary({
      transactions: ledgerInputs,
      instrumentsById,
      accountNamesById,
      market: {
        now,
        staleThresholdMinutes,
        pricesByInstrumentId,
        fxToPlnByCurrency,
      },
      query,
    });
  };

  if (options?.executor) {
    return withTenantTransactionOn(options.executor, userId, runner);
  }
  return withTenantTransaction(userId, runner);
}
