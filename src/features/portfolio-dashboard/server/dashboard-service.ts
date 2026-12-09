import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  PortfolioSummaryQuerySchema,
  type AllocationBucketDto,
  type PortfolioSummaryDto,
  type PortfolioSummaryQuery,
} from "@/contracts/portfolio";
import { getDb, type AppDatabase } from "@/db/client";
import { withTenantTransactionOn } from "@/db/rls";
import { brokerAccounts } from "@/db/schema";
import { computePortfolioSummaryForUser } from "@/features/ledger-engine/portfolio-service";
import type { PortfolioPrincipal } from "@/lib/auth-guards";
import { ZERO, d, formatMoney2, type DecimalInstance } from "@/lib/decimal";

export const PortfolioSummaryRouteQuerySchema = PortfolioSummaryQuerySchema.extend({
  search: z.string().trim().max(80).optional(),
});
export type PortfolioSummaryRouteQuery = z.infer<
  typeof PortfolioSummaryRouteQuerySchema
>;

export interface PortfolioDashboardAccountDto {
  id: string;
  name: string;
  brokerPreset: string;
  currency: string;
}

export interface PortfolioImpersonationDto {
  targetEmail: string;
  consentId: string;
  expiresAt: string;
}

export interface PortfolioSummaryResponseDto extends PortfolioSummaryDto {
  accounts: PortfolioDashboardAccountDto[];
  impersonation: PortfolioImpersonationDto | null;
}

export interface GetPortfolioDashboardOptions {
  executor?: AppDatabase;
  now?: Date;
  staleThresholdMinutes?: number;
  listAccounts?: (userId: string) => Promise<PortfolioDashboardAccountDto[]>;
}

function accumulateDecimalBucket(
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

function finalizeDecimalBuckets(
  map: ReadonlyMap<string, { label: string; valuePln: DecimalInstance }>,
  totalValuePln: DecimalInstance,
): AllocationBucketDto[] {
  const entries = [...map.entries()].sort(([, a], [, b]) => {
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

/**
 * Filters a computed PortfolioSummaryDto by free-text search query and
 * recalculates KPI totals, Price/FX decomposition, weights, and allocation buckets
 * using exact fixed-point decimal arithmetic (AC-20, AC-28).
 */
export function applySearchFilterToSummary(
  summary: PortfolioSummaryDto,
  searchQuery?: string,
): PortfolioSummaryDto {
  const trimmed = searchQuery?.trim();
  if (!trimmed) {
    return summary;
  }

  const needle = trimmed.toLowerCase();
  const matchedHoldings = summary.holdings.filter((h) => {
    const haystacks = [
      h.ticker,
      h.instrumentName,
      h.isin ?? "",
      h.mic,
      h.accountName,
      h.effectiveAssetClass,
      h.effectiveExposureRegion,
      h.currency,
      ...h.tags,
    ];
    return haystacks.some((item) => item.toLowerCase().includes(needle));
  });

  let totalValuePln = ZERO;
  let totalCostBasisPln = ZERO;
  let unrealizedTotalPln = ZERO;
  let unrealizedPriceReturnPln = ZERO;
  let unrealizedFxImpactPln = ZERO;

  let realizedCapitalPnlPln = ZERO;
  let realizedPriceReturnPln = ZERO;
  let realizedFxImpactPln = ZERO;
  let realizedCashflowPln = ZERO;

  for (const h of matchedHoldings) {
    totalCostBasisPln = totalCostBasisPln.plus(d(h.costBasisPln));
    realizedCapitalPnlPln = realizedCapitalPnlPln.plus(d(h.realizedCapitalPnlPln));
    realizedPriceReturnPln = realizedPriceReturnPln.plus(
      d(h.realizedPriceReturnPln),
    );
    realizedFxImpactPln = realizedFxImpactPln.plus(d(h.realizedFxImpactPln));
    realizedCashflowPln = realizedCashflowPln.plus(d(h.realizedCashflowPln));

    if (h.marketValuePln !== null) {
      totalValuePln = totalValuePln.plus(d(h.marketValuePln));
    }
    if (h.unrealizedTotalPln !== null) {
      unrealizedTotalPln = unrealizedTotalPln.plus(d(h.unrealizedTotalPln));
    }
    if (h.unrealizedPriceReturnPln !== null) {
      unrealizedPriceReturnPln = unrealizedPriceReturnPln.plus(
        d(h.unrealizedPriceReturnPln),
      );
    }
    if (h.unrealizedFxImpactPln !== null) {
      unrealizedFxImpactPln = unrealizedFxImpactPln.plus(
        d(h.unrealizedFxImpactPln),
      );
    }
  }

  const byAssetClassMap = new Map<
    string,
    { label: string; valuePln: DecimalInstance }
  >();
  const byMicMap = new Map<string, { label: string; valuePln: DecimalInstance }>();
  const byExposureMap = new Map<
    string,
    { label: string; valuePln: DecimalInstance }
  >();
  const byCurrencyMap = new Map<
    string,
    { label: string; valuePln: DecimalInstance }
  >();
  const byAccountMap = new Map<
    string,
    { label: string; valuePln: DecimalInstance }
  >();
  const byTagMap = new Map<string, { label: string; valuePln: DecimalInstance }>();

  const staleTickersMap = new Map<
    string,
    { ticker: string; mic: string; fetchedAt: string | null }
  >();

  const updatedHoldings = matchedHoldings.map((h) => {
    if (h.isStale) {
      const key = `${h.ticker}::${h.mic}`;
      if (!staleTickersMap.has(key)) {
        staleTickersMap.set(key, {
          ticker: h.ticker,
          mic: h.mic,
          fetchedAt: h.priceFetchedAt,
        });
      }
    }

    let weightPct = "0.00";
    if (h.marketValuePln !== null && totalValuePln.gt(ZERO)) {
      const mv = d(h.marketValuePln);
      weightPct = formatMoney2(mv.div(totalValuePln).times("100"));

      accumulateDecimalBucket(
        byAssetClassMap,
        h.effectiveAssetClass,
        h.effectiveAssetClass,
        mv,
      );
      accumulateDecimalBucket(byMicMap, h.mic, h.mic, mv);
      accumulateDecimalBucket(
        byExposureMap,
        h.effectiveExposureRegion,
        h.effectiveExposureRegion,
        mv,
      );
      accumulateDecimalBucket(byCurrencyMap, h.currency, h.currency, mv);
      accumulateDecimalBucket(byAccountMap, h.accountId, h.accountName, mv);

      if (h.tags.length === 0) {
        accumulateDecimalBucket(byTagMap, "__untagged__", "Untagged", mv);
      } else {
        for (const tag of h.tags) {
          accumulateDecimalBucket(byTagMap, tag, tag, mv);
        }
      }
    }

    return {
      ...h,
      weightPct,
    };
  });

  const unrealizedReturnPct = totalCostBasisPln.gt(ZERO)
    ? unrealizedTotalPln.div(totalCostBasisPln).times("100")
    : ZERO;

  const realizedTotalPln = realizedCapitalPnlPln.plus(realizedCashflowPln);
  const staleTickers = [...staleTickersMap.values()].sort((a, b) =>
    a.ticker.localeCompare(b.ticker),
  );

  return {
    ...summary,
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
    holdings: updatedHoldings,
    allocations: {
      byAssetClass: finalizeDecimalBuckets(byAssetClassMap, totalValuePln),
      byMic: finalizeDecimalBuckets(byMicMap, totalValuePln),
      byExposureRegion: finalizeDecimalBuckets(byExposureMap, totalValuePln),
      byCurrency: finalizeDecimalBuckets(byCurrencyMap, totalValuePln),
      byAccount: finalizeDecimalBuckets(byAccountMap, totalValuePln),
      byTag: finalizeDecimalBuckets(byTagMap, totalValuePln),
    },
  };
}

async function listTenantAccounts(
  userId: string,
  executor?: AppDatabase,
): Promise<PortfolioDashboardAccountDto[]> {
  const db = executor ?? getDb();
  return withTenantTransactionOn(db, userId, async (tx) =>
    tx
      .select({
        id: brokerAccounts.id,
        name: brokerAccounts.name,
        brokerPreset: brokerAccounts.brokerPreset,
        currency: brokerAccounts.currency,
      })
      .from(brokerAccounts)
      .where(eq(brokerAccounts.userId, userId))
      .orderBy(asc(brokerAccounts.name)),
  );
}

/**
 * Resolves the tenant's portfolio summary via computePortfolioSummaryForUser(),
 * logical account list, and optional support impersonation banner context.
 */
export async function getPortfolioDashboardData(
  principal: PortfolioPrincipal,
  query?: PortfolioSummaryRouteQuery,
  options?: GetPortfolioDashboardOptions,
): Promise<PortfolioSummaryResponseDto> {
  const coreQuery: PortfolioSummaryQuery = {
    ...(query?.accountId ? { accountId: query.accountId } : {}),
    ...(query?.assetClass ? { assetClass: query.assetClass } : {}),
    ...(query?.mic ? { mic: query.mic } : {}),
    ...(query?.exposureRegion ? { exposureRegion: query.exposureRegion } : {}),
    ...(query?.currency ? { currency: query.currency } : {}),
    ...(query?.tag ? { tag: query.tag } : {}),
  };

  const accountsLoader =
    options?.listAccounts ??
    ((uid: string) => listTenantAccounts(uid, options?.executor));

  const [rawSummary, accounts] = await Promise.all([
    computePortfolioSummaryForUser(principal.tenantUserId, coreQuery, {
      executor: options?.executor,
      now: options?.now,
      staleThresholdMinutes: options?.staleThresholdMinutes,
    }),
    accountsLoader(principal.tenantUserId),
  ]);

  const filteredSummary = applySearchFilterToSummary(rawSummary, query?.search);

  const impersonation: PortfolioImpersonationDto | null =
    principal.isImpersonated &&
    principal.targetEmail &&
    principal.consentId &&
    principal.impersonationExpiresAt
      ? {
          targetEmail: principal.targetEmail,
          consentId: principal.consentId,
          expiresAt: principal.impersonationExpiresAt.toISOString(),
        }
      : null;

  return {
    ...filteredSummary,
    accounts,
    impersonation,
  };
}
