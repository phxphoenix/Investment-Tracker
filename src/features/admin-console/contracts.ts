import { z } from "zod";
import { PlanTierSchema, UserStatusSchema } from "@/contracts/auth";
import type {
  AdminAuditLogDto,
  AdminUserSummaryDto,
  ImpersonationStatusDto,
  InviteCodeDto,
} from "@/contracts/admin";
import {
  CurrencyCodeSchema,
  PositiveDecimalStringSchema,
  UuidSchema,
} from "@/contracts/common";
import { AssetClassSchema, type AssetClass } from "@/contracts/instruments";

export const AdminUpdateInstrumentBodySchema = z
  .object({
    isin: z.string().trim().max(32).nullable().optional(),
    name: z.string().trim().min(1).max(160).optional(),
    assetClass: AssetClassSchema.optional(),
    listingCountry: z.string().trim().min(2).max(60).optional(),
    exposureRegion: z.string().trim().min(1).max(80).optional(),
    currency: CurrencyCodeSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one instrument field must be provided.",
  });
export type AdminUpdateInstrumentBody = z.infer<
  typeof AdminUpdateInstrumentBodySchema
>;

export const AdminCorporateSplitBodySchema = z
  .object({
    effectiveDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD effective date"),
    splitRatio: PositiveDecimalStringSchema,
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
export type AdminCorporateSplitBody = z.infer<
  typeof AdminCorporateSplitBodySchema
>;

export const AdminUpdateUserBodySchema = z
  .object({
    status: UserStatusSchema.optional(),
    planTier: PlanTierSchema.optional(),
    resetTwoFactor: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.status !== undefined ||
      data.planTier !== undefined ||
      data.resetTwoFactor === true,
    {
      message: "At least one user access update field must be provided.",
    },
  );
export type AdminUpdateUserBody = z.infer<typeof AdminUpdateUserBodySchema>;

export const AdminAuditLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  action: z.string().trim().max(80).optional(),
});
export type AdminAuditLogsQuery = z.infer<typeof AdminAuditLogsQuerySchema>;

export const AdminInstrumentListQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  assetClass: AssetClassSchema.optional(),
  activeOnly: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

export interface AdminInstrumentDto {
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
  cachedPrice: string | null;
  priceCurrency: string | null;
  priceFetchedAt: string | null;
  priceStatus: "FRESH" | "ERROR" | null;
  priceProvider: string | null;
  lastError: string | null;
}

export interface CorporateActionDto {
  id: string;
  instrumentId: string;
  ticker: string;
  mic: string;
  actionType: string;
  effectiveDate: string;
  splitRatio: string;
  notes: string | null;
  createdAt: string;
}

export interface MarketSyncLogDto {
  id: string;
  provider: string;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  tickersAttempted: number;
  tickersSucceeded: number;
  tickersFailed: number;
  errorSummary: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface StaleTickerDto {
  instrumentId: string;
  ticker: string;
  mic: string;
  currency: string;
  provider: string | null;
  status: "FRESH" | "ERROR" | "MISSING";
  fetchedAt: string | null;
  lastError: string | null;
}

export interface DataHealthSummaryDto {
  activeTargetsCount: number;
  freshCount: number;
  staleOrErrorCount: number;
  staleThresholdMinutes: number;
  lastSyncAt: string | null;
  lastNbpFxAt: string | null;
  staleTickers: StaleTickerDto[];
  recentSyncLogs: MarketSyncLogDto[];
}

export interface AdminAuditLogViewDto extends AdminAuditLogDto {
  adminEmail: string | null;
  targetEmail: string | null;
}

export interface AdminAuditLogsPageDto {
  items: AdminAuditLogViewDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface AdminConsoleBootstrapDto {
  adminEmail: string;
  instruments: AdminInstrumentDto[];
  corporateActions: CorporateActionDto[];
  dataHealth: DataHealthSummaryDto;
  users: AdminUserSummaryDto[];
  invites: InviteCodeDto[];
  auditLogs: AdminAuditLogsPageDto;
  impersonationStatus: ImpersonationStatusDto;
  featureFlags: {
    adminImpersonation: boolean;
    backgroundSyncEnabled: boolean;
  };
}

export const AdminPathIdSchema = UuidSchema;
