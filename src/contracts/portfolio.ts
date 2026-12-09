import { z } from "zod";
import { CurrencyCodeSchema, UuidSchema } from "./common";
import { AssetClassSchema, type AssetClass } from "./instruments";

export const PortfolioSummaryQuerySchema = z.object({
  accountId: UuidSchema.optional(),
  assetClass: AssetClassSchema.optional(),
  mic: z.string().trim().max(20).optional(),
  exposureRegion: z.string().trim().max(80).optional(),
  currency: CurrencyCodeSchema.optional(),
  tag: z.string().trim().max(50).optional(),
});
export type PortfolioSummaryQuery = z.infer<typeof PortfolioSummaryQuerySchema>;

export interface HoldingValuationDto {
  accountId: string;
  accountName: string;
  instrumentId: string;
  ticker: string;
  mic: string;
  isin: string | null;
  instrumentName: string;
  currency: string;
  effectiveAssetClass: AssetClass;
  listingCountry: string;
  effectiveExposureRegion: string;
  tags: string[];
  heldQuantity: string;
  avgUnitCostNative: string;
  avgUnitCostPln: string;
  costBasisNative: string;
  costBasisPln: string;
  currentPriceNative: string | null;
  currentFxToPln: string | null;
  marketValueNative: string | null;
  marketValuePln: string | null;
  unrealizedTotalPln: string | null;
  unrealizedPriceReturnPln: string | null;
  unrealizedFxImpactPln: string | null;
  unrealizedReturnPct: string | null;
  realizedCapitalPnlPln: string;
  realizedPriceReturnPln: string;
  realizedFxImpactPln: string;
  realizedCashflowPln: string;
  weightPct: string;
  isStale: boolean;
  priceFetchedAt: string | null;
}

export interface AllocationBucketDto {
  key: string;
  label: string;
  valuePln: string;
  weightPct: string;
}

export interface PortfolioSummaryDto {
  baseCurrency: "PLN";
  totalValuePln: string;
  totalCostBasisPln: string;
  unrealizedTotalPln: string;
  unrealizedPriceReturnPln: string;
  unrealizedFxImpactPln: string;
  unrealizedReturnPct: string;
  realizedCapitalPnlPln: string;
  realizedPriceReturnPln: string;
  realizedFxImpactPln: string;
  realizedCashflowPln: string;
  realizedTotalPln: string;
  staleTickersCount: number;
  staleTickers: Array<{ ticker: string; mic: string; fetchedAt: string | null }>;
  latestFxRates: Array<{ pair: string; rate: string; rateDate: string }>;
  holdings: HoldingValuationDto[];
  allocations: {
    byAssetClass: AllocationBucketDto[];
    byMic: AllocationBucketDto[];
    byExposureRegion: AllocationBucketDto[];
    byCurrency: AllocationBucketDto[];
    byAccount: AllocationBucketDto[];
    byTag: AllocationBucketDto[];
  };
}
