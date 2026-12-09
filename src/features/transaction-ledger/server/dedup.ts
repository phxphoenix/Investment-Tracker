import { createHash } from "node:crypto";
import type { TransactionType } from "@/contracts/transactions";
import { formatFixed8 } from "@/lib/decimal";

export interface CanonicalDedupInput {
  accountName: string;
  executedAt: Date | string;
  type: TransactionType;
  ticker: string;
  mic?: string | null;
  quantity: string;
  unitPrice: string;
  currency: string;
  fee?: string;
  splitRatio?: string | null;
}

/**
 * Computes the canonical SHA-256 deduplication hash over normalized transaction fields.
 * Shared format guarantees deterministic duplicate detection across manual CRUD and imports.
 */
export function computeCanonicalDedupHash(input: CanonicalDedupInput): string {
  const executedIso =
    input.executedAt instanceof Date
      ? input.executedAt.toISOString()
      : new Date(input.executedAt).toISOString();

  const payload = [
    input.accountName.trim().toLowerCase(),
    executedIso,
    input.type,
    input.ticker.trim().toUpperCase(),
    (input.mic ?? "").trim().toUpperCase(),
    formatFixed8(input.quantity),
    formatFixed8(input.unitPrice),
    input.currency.trim().toUpperCase(),
    formatFixed8(input.fee ?? "0"),
    input.splitRatio ? formatFixed8(input.splitRatio) : "",
  ].join("|");

  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function extractPgErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") {
    return null;
  }
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") {
    return direct;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") {
      return nested;
    }
  }
  return null;
}
