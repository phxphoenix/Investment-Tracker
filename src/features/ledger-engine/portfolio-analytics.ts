import type { AssetClass } from "@/contracts/instruments";
import type {
  AllocationBucketDto,
  HoldingValuationDto,
  PortfolioSummaryDto,
  PortfolioSummaryQuery,
} from "@/contracts/portfolio";
import {
  ZERO,
  d,
  formatFixed8,
  formatMoney2,
  type DecimalInstance,
} from "@/lib/decimal";
import {
  replayLedgerPositions,
  valuatePosition,
  type LedgerPositionState,
  type LedgerTransactionInput,
} from "./wac-replay";

export interface PortfolioInstrumentMetadata {
  instrumentId: string;
  isin: string | null;
  ticker: string;
  mic: string;
  name: string;
  defaultAssetClass: AssetClass;
  listingCountry: string;
  defaultExposureRegion: string;
  currency: string;
  effectiveAssetClass: AssetClass;
  effectiveExposureRegion: string;
  tags: string[];
}

export interface CachedMarketPrice {
  price: string;
  currency: string;
  fetchedAt: Date;
  status: "FRESH" | "ERROR";
}

export interface CachedFxRate {
  rate: string;
  rateDate: string;
}

export interface PortfolioMarketSnapshot {
  now: Date;
  staleThresholdMinutes: number;
  pricesByInstrumentId: ReadonlyMap<string, CachedMarketPrice>;
  fxToPlnByCurrency: ReadonlyMap<string, CachedFxRate>;
}

export interface BuildPortfolioSummaryInput {
  transactions: readonly LedgerTransactionInput[];
  instrumentsById: ReadonlyMap<string, PortfolioInstrumentMetadata>;
  market: PortfolioMarketSnapshot;
  query?: PortfolioSummaryQuery;
  accountNamesById?: ReadonlyMap<string, string>;
}

interface InternalHoldingRecord {
  dto: HoldingValuationDto;
  marketValuePlnDecimal: DecimalInstance | null;
  costBasisPlnDecimal: DecimalInstance;
  unrealizedTotalDecimal: DecimalInstance | null;
  unrealizedPriceDecimal: DecimalInstance | null;
  unrealizedFxDecimal: DecimalInstance | null;
  accountLabel: string;
}

function matchesPortfolioFilters(
  position: LedgerPositionState,
  meta: PortfolioInstrumentMetadata,
  query?: PortfolioSummaryQuery,
): boolean {
  if (!query) {
    return true;
  }
  if (query.accountId && position.accountId !== query.accountId) {
    return false;
  }
  if (query.assetClass && meta.effectiveAssetClass !== query.assetClass) {
    return false;
  }
  if (query.mic && meta.mic.toUpperCase() !== query.mic.trim().toUpperCase()) {
    return false;
  }
  if (
    query.exposureRegion &&
    meta.effectiveExposureRegion.toLowerCase() !==
      query.exposureRegion.trim().toLowerCase()
  ) {
    return false;
  }
  if (
    query.currency &&
    meta.currency.toUpperCase() !== query.currency.trim().toUpperCase()
  ) {
    return false;
  }
  if (query.tag) {
    const targetTag = query.tag.trim().toLowerCase();
    const hasTag = meta.tags.some((t) => t.toLowerCase() === targetTag);
    if (!hasTag) {
      return false;
    }
  }
  return true;
}

function buildAllocationsFromBuckets(
  bucketTotals: ReadonlyMap<string, { label: string; valuePln: DecimalInstance }>,
  totalValuePln: DecimalInstance,
): AllocationBucketDto[] {
  const entries = [...bucketTotals.entries()].sort(([, a], [, b]) => {
    if (b.valuePln.gt(a.valuePln)) return 1;
    if (b.valuePln.lt(a.valuePln)) return -1;
    return a.label.localeCompare(b.label);
  });

  return entries.map(([key, item]) => {
    const weight = totalValuePln.gt(ZERO)
      ? item.valuePln.div(totalValuePln).times("100")
      : ZERO;
    return {
      key,
      label: item.label,
      valuePln: formatMoney2(item.valuePln),
      weightPct: formatMoney2(weight),
    };
  });
}

function accumulateBucket(
  map: Map<string, { label: string; valuePln: DecimalInstance }>,
  key: string,
  label: string,
  amount: DecimalInstance,
): void {
  const existing = map.get(key);
  if (existing) {
    existing.valuePln = existing.valuePln.plus(amount);
  } else {
    map.set(key, { label, valuePln: amount });
  }
}

/**
 * Pure portfolio analytics builder: computes open holdings, dual-currency valuations,
 * Price Return vs FX Impact decomposition, realized/unrealized totals, stale quote
 * warnings, and multi-dimensional allocation breakdowns.
 */
export function buildPortfolioSummary(
  input: BuildPortfolioSummaryInput,
): PortfolioSummaryDto {
  const positions = replayLedgerPositions(input.transactions);
  const staleCutoffMs =
    input.market.now.getTime() - input.market.staleThresholdMinutes * 60_000;

  let totalValuePln = ZERO;
  let totalCostBasisPln = ZERO;
  let unrealizedTotalPln = ZERO;
  let unrealizedPriceReturnPln = ZERO;
  let unrealizedFxImpactPln = ZERO;

  let realizedCapitalPnlPln = ZERO;
  let realizedPriceReturnPln = ZERO;
  let realizedFxImpactPln = ZERO;
  let realizedCashflowPln = ZERO;

  const staleTickersMap = new Map<
    string,
    { ticker: string; mic: string; fetchedAt: string | null }
  >();
  const holdingRecords: InternalHoldingRecord[] = [];

  for (const pos of positions) {
    const meta = input.instrumentsById.get(pos.instrumentId);
    if (!meta) {
      continue;
    }
    if (!matchesPortfolioFilters(pos, meta, input.query)) {
      continue;
    }

    // Realized metrics include both open and closed positions matching active filters (AC-19)
    realizedCapitalPnlPln = realizedCapitalPnlPln.plus(pos.realizedCapitalPnlPln);
    realizedPriceReturnPln = realizedPriceReturnPln.plus(pos.realizedPriceReturnPln);
    realizedFxImpactPln = realizedFxImpactPln.plus(pos.realizedFxImpactPln);
    realizedCashflowPln = realizedCashflowPln.plus(pos.realizedCashflowPln);

    if (pos.heldQty.lte(ZERO)) {
      continue;
    }

    const accountName =
      pos.accountName ||
      input.accountNamesById?.get(pos.accountId) ||
      pos.accountId;

    const cachedPrice = input.market.pricesByInstrumentId.get(pos.instrumentId);
    const fxEntry =
      meta.currency.toUpperCase() === "PLN"
        ? { rate: "1.00000000", rateDate: input.market.now.toISOString().slice(0, 10) }
        : input.market.fxToPlnByCurrency.get(meta.currency.toUpperCase());

    const priceIsOldOrError =
      !cachedPrice ||
      cachedPrice.status === "ERROR" ||
      cachedPrice.fetchedAt.getTime() < staleCutoffMs;
    const isStale = priceIsOldOrError || !fxEntry;

    if (isStale) {
      const staleKey = `${meta.ticker}::${meta.mic}`;
      if (!staleTickersMap.has(staleKey)) {
        staleTickersMap.set(staleKey, {
          ticker: meta.ticker,
          mic: meta.mic,
          fetchedAt: cachedPrice ? cachedPrice.fetchedAt.toISOString() : null,
        });
      }
    }

    totalCostBasisPln = totalCostBasisPln.plus(pos.costBasisPln);

    let marketValueNativeStr: string | null = null;
    let marketValuePlnStr: string | null = null;
    let unrealizedTotalStr: string | null = null;
    let unrealizedPriceStr: string | null = null;
    let unrealizedFxStr: string | null = null;
    let unrealizedPctStr: string | null = null;

    let marketValuePlnDecimal: DecimalInstance | null = null;
    let unrealizedTotalDecimal: DecimalInstance | null = null;
    let unrealizedPriceDecimal: DecimalInstance | null = null;
    let unrealizedFxDecimal: DecimalInstance | null = null;

    if (cachedPrice && fxEntry) {
      const val = valuatePosition(pos, cachedPrice.price, fxEntry.rate);
      marketValueNativeStr = formatMoney2(val.marketValueNative);
      marketValuePlnStr = formatMoney2(val.marketValuePln);
      unrealizedTotalStr = formatMoney2(val.unrealizedTotalPln);
      unrealizedPriceStr = formatMoney2(val.unrealizedPriceReturnPln);
      unrealizedFxStr = formatMoney2(val.unrealizedFxImpactPln);
      unrealizedPctStr = formatMoney2(val.unrealizedReturnPct);

      marketValuePlnDecimal = val.marketValuePln;
      unrealizedTotalDecimal = val.unrealizedTotalPln;
      unrealizedPriceDecimal = val.unrealizedPriceReturnPln;
      unrealizedFxDecimal = val.unrealizedFxImpactPln;

      totalValuePln = totalValuePln.plus(val.marketValuePln);
      unrealizedTotalPln = unrealizedTotalPln.plus(val.unrealizedTotalPln);
      unrealizedPriceReturnPln = unrealizedPriceReturnPln.plus(
        val.unrealizedPriceReturnPln,
      );
      unrealizedFxImpactPln = unrealizedFxImpactPln.plus(val.unrealizedFxImpactPln);
    }

    holdingRecords.push({
      dto: {
        accountId: pos.accountId,
        accountName,
        instrumentId: pos.instrumentId,
        ticker: meta.ticker,
        mic: meta.mic,
        isin: meta.isin,
        instrumentName: meta.name,
        currency: meta.currency,
        effectiveAssetClass: meta.effectiveAssetClass,
        listingCountry: meta.listingCountry,
        effectiveExposureRegion: meta.effectiveExposureRegion,
        tags: meta.tags,
        heldQuantity: formatFixed8(pos.heldQty),
        avgUnitCostNative: formatFixed8(pos.avgUnitCostNative),
        avgUnitCostPln: formatFixed8(pos.avgUnitCostPln),
        costBasisNative: formatMoney2(pos.costBasisNative),
        costBasisPln: formatMoney2(pos.costBasisPln),
        currentPriceNative: cachedPrice ? cachedPrice.price : null,
        currentFxToPln: fxEntry ? fxEntry.rate : null,
        marketValueNative: marketValueNativeStr,
        marketValuePln: marketValuePlnStr,
        unrealizedTotalPln: unrealizedTotalStr,
        unrealizedPriceReturnPln: unrealizedPriceStr,
        unrealizedFxImpactPln: unrealizedFxStr,
        unrealizedReturnPct: unrealizedPctStr,
        realizedCapitalPnlPln: formatMoney2(pos.realizedCapitalPnlPln),
        realizedPriceReturnPln: formatMoney2(pos.realizedPriceReturnPln),
        realizedFxImpactPln: formatMoney2(pos.realizedFxImpactPln),
        realizedCashflowPln: formatMoney2(pos.realizedCashflowPln),
        weightPct: "0.00",
        isStale,
        priceFetchedAt: cachedPrice ? cachedPrice.fetchedAt.toISOString() : null,
      },
      marketValuePlnDecimal,
      costBasisPlnDecimal: pos.costBasisPln,
      unrealizedTotalDecimal,
      unrealizedPriceDecimal,
      unrealizedFxDecimal,
      accountLabel: accountName,
    });
  }

  // Compute weights and multi-dimensional allocations across open holdings
  const byAssetClassMap = new Map<string, { label: string; valuePln: DecimalInstance }>();
  const byMicMap = new Map<string, { label: string; valuePln: DecimalInstance }>();
  const byExposureMap = new Map<string, { label: string; valuePln: DecimalInstance }>();
  const byCurrencyMap = new Map<string, { label: string; valuePln: DecimalInstance }>();
  const byAccountMap = new Map<string, { label: string; valuePln: DecimalInstance }>();
  const byTagMap = new Map<string, { label: string; valuePln: DecimalInstance }>();

  for (const record of holdingRecords) {
    if (record.marketValuePlnDecimal && totalValuePln.gt(ZERO)) {
      const weight = record.marketValuePlnDecimal.div(totalValuePln).times("100");
      record.dto.weightPct = formatMoney2(weight);
    }

    const mv = record.marketValuePlnDecimal;
    if (!mv) {
      continue;
    }

    accumulateBucket(
      byAssetClassMap,
      record.dto.effectiveAssetClass,
      record.dto.effectiveAssetClass,
      mv,
    );
    accumulateBucket(byMicMap, record.dto.mic, record.dto.mic, mv);
    accumulateBucket(
      byExposureMap,
      record.dto.effectiveExposureRegion,
      record.dto.effectiveExposureRegion,
      mv,
    );
    accumulateBucket(byCurrencyMap, record.dto.currency, record.dto.currency, mv);
    accumulateBucket(byAccountMap, record.dto.accountId, record.accountLabel, mv);

    if (record.dto.tags.length === 0) {
      accumulateBucket(byTagMap, "__untagged__", "Untagged", mv);
    } else {
      for (const tag of record.dto.tags) {
        accumulateBucket(byTagMap, tag, tag, mv);
      }
    }
  }

  holdingRecords.sort((a, b) => {
    const aVal = a.marketValuePlnDecimal ?? a.costBasisPlnDecimal;
    const bVal = b.marketValuePlnDecimal ?? b.costBasisPlnDecimal;
    if (bVal.gt(aVal)) return 1;
    if (bVal.lt(aVal)) return -1;
    return a.dto.ticker.localeCompare(b.dto.ticker);
  });

  const unrealizedReturnPct = totalCostBasisPln.gt(ZERO)
    ? unrealizedTotalPln.div(totalCostBasisPln).times("100")
    : ZERO;

  const realizedTotalPln = realizedCapitalPnlPln.plus(realizedCashflowPln);

  const latestFxRates = [...input.market.fxToPlnByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, entry]) => ({
      pair: `${currency}/PLN`,
      rate: d(entry.rate).toFixed(4),
      rateDate: entry.rateDate,
    }));

  const staleTickers = [...staleTickersMap.values()].sort((a, b) =>
    a.ticker.localeCompare(b.ticker),
  );

  return {
    baseCurrency: "PLN",
    totalValuePln: formatMoney2(totalValuePln),
    totalCostBasisPln: formatMoney2(totalCostBasisPln),
    unrealizedTotalPln: formatMoney2(unrealizedTotalPln),
    unrealizedPriceReturnPln: formatMoney2(unrealizedPriceReturnPln),
    unrealizedFxImpactPln: formatMoney2(unrealizedFxImpactPln),
    unrealizedReturnPct: formatMoney2(unrealizedReturnPct),
    realizedCapitalPnlPln: formatMoney2(realizedCapitalPnlPln),
    realizedPriceReturnPln: formatMoney2(realizedPriceReturnPln),
    realizedFxImpactPln: formatMoney2(realizedFxImpactPln),
    realizedCashflowPln: formatMoney2(realizedCashflowPln),
    realizedTotalPln: formatMoney2(realizedTotalPln),
    staleTickersCount: staleTickers.length,
    staleTickers,
    latestFxRates,
    holdings: holdingRecords.map((r) => r.dto),
    allocations: {
      byAssetClass: buildAllocationsFromBuckets(byAssetClassMap, totalValuePln),
      byMic: buildAllocationsFromBuckets(byMicMap, totalValuePln),
      byExposureRegion: buildAllocationsFromBuckets(byExposureMap, totalValuePln),
      byCurrency: buildAllocationsFromBuckets(byCurrencyMap, totalValuePln),
      byAccount: buildAllocationsFromBuckets(byAccountMap, totalValuePln),
      byTag: buildAllocationsFromBuckets(byTagMap, totalValuePln),
    },
  };
}
