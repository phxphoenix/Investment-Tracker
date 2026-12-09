import { z } from "zod";
import {
  CurrencyCodeSchema,
  PositiveDecimalStringSchema,
  UuidSchema,
} from "./common";

export const AssetClassSchema = z.enum([
  "ETF",
  "Stocks",
  "Cryptocurrencies",
  "Bonds",
  "Commodities",
  "Cash",
]);
export type AssetClass = z.infer<typeof AssetClassSchema>;

export const OverrideInstrumentInputSchema = z
  .object({
    assetClassOverride: AssetClassSchema.nullable().optional(),
    exposureRegionOverride: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .strict();
export type OverrideInstrumentInput = z.infer<typeof OverrideInstrumentInputSchema>;

export const CreateTagInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Tag cannot be empty")
      .max(50, "Tag cannot exceed 50 characters"),
  })
  .strict();
export type CreateTagInput = z.infer<typeof CreateTagInputSchema>;

export const ListInstrumentsQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  assetClass: AssetClassSchema.optional(),
  mic: z.string().trim().max(20).optional(),
  currency: CurrencyCodeSchema.optional(),
});

export const CreateInstrumentInputSchema = z
  .object({
    isin: z.string().trim().max(32).nullable().optional(),
    ticker: z.string().trim().min(1).max(32),
    mic: z.string().trim().min(1).max(20),
    name: z.string().trim().min(1).max(160),
    assetClass: AssetClassSchema,
    listingCountry: z.string().trim().min(2).max(60),
    exposureRegion: z.string().trim().min(1).max(80),
    currency: CurrencyCodeSchema,
    isActive: z.boolean().default(true),
  })
  .strict();
export type CreateInstrumentInput = z.infer<typeof CreateInstrumentInputSchema>;

export const UpdateInstrumentInputSchema = z
  .object({
    id: UuidSchema,
    isin: z.string().trim().max(32).nullable().optional(),
    name: z.string().trim().min(1).max(160).optional(),
    assetClass: AssetClassSchema.optional(),
    listingCountry: z.string().trim().min(2).max(60).optional(),
    exposureRegion: z.string().trim().min(1).max(80).optional(),
    currency: CurrencyCodeSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
export type UpdateInstrumentInput = z.infer<typeof UpdateInstrumentInputSchema>;

export const CorporateActionInputSchema = z
  .object({
    instrumentId: UuidSchema,
    actionType: z.literal("SPLIT").default("SPLIT"),
    effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    splitRatio: PositiveDecimalStringSchema,
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
export type CorporateActionInput = z.infer<typeof CorporateActionInputSchema>;

export interface UserTagDto {
  id: string;
  name: string;
}

export interface InstrumentDto {
  id: string;
  isin: string | null;
  ticker: string;
  mic: string;
  name: string;
  assetClass: AssetClass;
  listingCountry: string;
  exposureRegion: string;
  currency: string;
  isActive: boolean;
  assetClassOverride: AssetClass | null;
  exposureRegionOverride: string | null;
  effectiveAssetClass: AssetClass;
  effectiveExposureRegion: string;
  tags: UserTagDto[];
  cachedPrice: string | null;
  priceCurrency: string | null;
  priceFetchedAt: string | null;
  priceStatus: "FRESH" | "ERROR" | null;
}
