import { createHash } from "node:crypto";
import type { TransactionType } from "@/contracts/transactions";
import { formatFixed8 } from "@/lib/decimal";

export interface CanonicalDedupInput {
  executedAt: Date | string;
  accountName: string;
  type: TransactionType | string;
  ticker: string;
  mic?: string | null;
  quantity: string;
  unitPrice: string;
  currency: string;
  fee?: string;
  splitRatio?: string | null;
}

/**
 * Builds a deterministic canonical tuple string over normalized transaction fields (AC-14).
 * Uses fixed-point 8-decimal formatting so "5" and "5.00000000" hash identically across
 * manual CRUD entries and CSV/XLSX imports.
 */
export function buildCanonicalTupleString(input: CanonicalDedupInput): string {
  const execDate =
    input.executedAt instanceof Date
      ? input.executedAt
      : new Date(input.executedAt);
  const executedIso = Number.isNaN(execDate.getTime())
    ? String(input.executedAt).trim()
    : execDate.toISOString();

  const accountNorm = input.accountName.trim().toLowerCase();
  const typeNorm = input.type.trim().toUpperCase();
  const tickerNorm = input.ticker.trim().toUpperCase();
  const qtyNorm = formatFixed8(input.quantity);
  const priceNorm = formatFixed8(input.unitPrice);
  const currencyNorm = input.currency.trim().toUpperCase();
  const feeNorm = formatFixed8(
    input.fee && input.fee.trim() !== "" ? input.fee : "0",
  );
  const splitNorm =
    input.splitRatio && input.splitRatio.trim() !== ""
      ? formatFixed8(input.splitRatio)
      : "";

  return [
    executedIso,
    accountNorm,
    typeNorm,
    tickerNorm,
    qtyNorm,
    priceNorm,
    currencyNorm,
    feeNorm,
    splitNorm,
  ].join("|");
}

/**
 * Computes the deterministic SHA-256 deduplication hash persisted on transactions.dedup_hash.
 */
export function computeCanonicalDedupHash(input: CanonicalDedupInput): string {
  const canonical = buildCanonicalTupleString(input);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}
