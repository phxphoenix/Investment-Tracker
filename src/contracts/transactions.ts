import { z } from "zod";
import { ZERO, d } from "@/lib/decimal";
import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  PositiveDecimalStringSchema,
  UuidSchema,
} from "./common";

export const TransactionTypeSchema = z.enum([
  "BUY",
  "SELL",
  "DIVIDEND",
  "WHT",
  "FEE",
  "SPLIT",
]);
export type TransactionType = z.infer<typeof TransactionTypeSchema>;

export const FxResolutionSourceSchema = z.enum([
  "NBP_TABLE_A",
  "NBP_CARRY_FORWARD",
  "MANUAL",
  "IDENTITY_PLN",
]);
export type FxResolutionSource = z.infer<typeof FxResolutionSourceSchema>;

export const CreateTransactionInputSchema = z
  .object({
    accountId: UuidSchema,
    instrumentId: UuidSchema,
    type: TransactionTypeSchema,
    executedAt: z.string().datetime({ offset: true }),
    quantity: DecimalStringSchema,
    unitPrice: DecimalStringSchema,
    currency: CurrencyCodeSchema,
    fxRateToPln: PositiveDecimalStringSchema.optional(),
    fxSource: FxResolutionSourceSchema.optional(),
    fee: DecimalStringSchema.default("0"),
    splitRatio: PositiveDecimalStringSchema.optional(),
    notes: z.string().max(500).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.type === "SPLIT" && !val.splitRatio) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["splitRatio"],
        message: "splitRatio is required for SPLIT transactions",
      });
    }
    if ((val.type === "BUY" || val.type === "SELL") && d(val.quantity).lte(ZERO)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["quantity"],
        message: "quantity must be greater than 0 for BUY and SELL transactions",
      });
    }
  });
export type CreateTransactionInput = z.infer<typeof CreateTransactionInputSchema>;

export const UpdateTransactionInputSchema = z
  .object({
    accountId: UuidSchema.optional(),
    instrumentId: UuidSchema.optional(),
    type: TransactionTypeSchema.optional(),
    executedAt: z.string().datetime({ offset: true }).optional(),
    quantity: DecimalStringSchema.optional(),
    unitPrice: DecimalStringSchema.optional(),
    currency: CurrencyCodeSchema.optional(),
    fxRateToPln: PositiveDecimalStringSchema.optional(),
    fxSource: FxResolutionSourceSchema.optional(),
    fee: DecimalStringSchema.optional(),
    splitRatio: PositiveDecimalStringSchema.optional(),
    notes: z.string().max(500).nullable().optional(),
  })
  .strict();
export type UpdateTransactionInput = z.infer<typeof UpdateTransactionInputSchema>;

export const ListTransactionsQuerySchema = z.object({
  accountId: UuidSchema.optional(),
  instrumentId: UuidSchema.optional(),
  type: TransactionTypeSchema.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListTransactionsQuery = z.infer<typeof ListTransactionsQuerySchema>;

export interface TransactionDto {
  id: string;
  accountId: string;
  accountName: string;
  instrumentId: string;
  ticker: string;
  mic: string;
  isin: string | null;
  instrumentName: string;
  type: TransactionType;
  executedAt: string;
  quantity: string;
  unitPrice: string;
  currency: string;
  fxRateToPln: string;
  fxSource: FxResolutionSource;
  fee: string;
  splitRatio: string | null;
  notes: string | null;
  createdAt: string;
}

export const FxResolveQuerySchema = z.object({
  currency: CurrencyCodeSchema,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD date"),
});

export interface FxResolveResponseDto {
  currency: string;
  requestedDate: string;
  resolvedRateDate: string;
  rateToPln: string;
  source: FxResolutionSource;
  isCarryForward: boolean;
}
