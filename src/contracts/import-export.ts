import { z } from "zod";
import { CurrencyCodeSchema, UuidSchema } from "./common";
import type { FxResolutionSource, TransactionType } from "./transactions";

export const ImportPresetSchema = z.enum([
  "UNIVERSAL_CSV",
  "XTB",
  "MBANK",
  "CUSTOM_MAPPING",
]);
export type ImportPreset = z.infer<typeof ImportPresetSchema>;

export interface ParsedLedgerCandidate {
  lineNumber: number;
  accountName: string;
  executedAt: string;
  type: TransactionType;
  isin?: string;
  ticker: string;
  mic?: string;
  quantity: string;
  unitPrice: string;
  currency: string;
  fxRateToPln?: string;
  fxSource?: FxResolutionSource;
  fee: string;
  splitRatio?: string;
  notes?: string;
  dedupHash: string;
}

export interface ImportRowError {
  lineNumber: number;
  field?: string;
  message: string;
}

export interface BrokerParser {
  readonly preset: ImportPreset;
  parse(
    fileBuffer: Buffer,
    filename: string,
    customMapping?: Record<string, string>,
  ): Promise<{
    detectedHeaders: string[];
    candidates: ParsedLedgerCandidate[];
    rowErrors: ImportRowError[];
  }>;
}

export interface ImportPreviewRowDto extends ParsedLedgerCandidate {
  status: "NEW" | "DUPLICATE" | "ERROR";
  instrumentId?: string;
  resolvedFxRateToPln?: string;
  resolvedFxSource?: FxResolutionSource;
  errorMessage?: string;
}

export interface ImportPreviewResponseDto {
  preset: ImportPreset;
  filename: string;
  detectedHeaders: string[];
  summary: {
    totalRows: number;
    newCount: number;
    duplicateCount: number;
    errorCount: number;
  };
  rows: ImportPreviewRowDto[];
  rowErrors: ImportRowError[];
}

export const ImportCommitCandidateSchema = z.object({
  lineNumber: z.number().int().positive(),
  accountName: z.string().trim().min(1).max(80),
  executedAt: z.string().datetime({ offset: true }),
  type: z.enum(["BUY", "SELL", "DIVIDEND", "WHT", "FEE", "SPLIT"]),
  instrumentId: UuidSchema,
  quantity: z.string(),
  unitPrice: z.string(),
  currency: CurrencyCodeSchema,
  fxRateToPln: z.string(),
  fxSource: z.enum(["NBP_TABLE_A", "NBP_CARRY_FORWARD", "MANUAL", "IDENTITY_PLN"]),
  fee: z.string(),
  splitRatio: z.string().optional(),
  notes: z.string().max(500).optional(),
  dedupHash: z.string().min(16).max(128),
});

export const ImportCommitInputSchema = z
  .object({
    preset: ImportPresetSchema,
    filename: z.string().trim().min(1).max(255),
    rows: z.array(ImportCommitCandidateSchema).min(1).max(5000),
  })
  .strict();
export type ImportCommitInput = z.infer<typeof ImportCommitInputSchema>;

export interface ImportCommitResponseDto {
  batchId: string;
  insertedRows: number;
  duplicateRows: number;
}
