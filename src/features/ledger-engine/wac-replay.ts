import type { TransactionType } from "@/contracts/transactions";
import {
  ONE,
  ZERO,
  d,
  type DecimalInstance,
} from "@/lib/decimal";
import { AppError, validationError } from "@/lib/errors";
import { withSyncSpan } from "@/lib/telemetry";

export interface LedgerTransactionInput {
  id: string;
  accountId: string;
  accountName?: string;
  instrumentId: string;
  type: TransactionType;
  executedAt: Date | string;
  createdAt?: Date | string;
  quantity: string;
  unitPrice: string;
  currency: string;
  fxRateToPln: string;
  fee: string;
  splitRatio?: string | null;
}

export interface LedgerPositionState {
  accountId: string;
  accountName: string;
  instrumentId: string;
  currency: string;
  heldQty: DecimalInstance;
  costBasisNative: DecimalInstance;
  costBasisPln: DecimalInstance;
  avgUnitCostNative: DecimalInstance;
  avgUnitCostPln: DecimalInstance;
  realizedCapitalPnlPln: DecimalInstance;
  realizedPriceReturnPln: DecimalInstance;
  realizedFxImpactPln: DecimalInstance;
  realizedCashflowNative: DecimalInstance;
  realizedCashflowPln: DecimalInstance;
  dividendGrossPln: DecimalInstance;
  whtPln: DecimalInstance;
  standaloneFeesPln: DecimalInstance;
  lastExecutedAt: Date | null;
}

export interface ValuatedPosition {
  marketValueNative: DecimalInstance;
  marketValuePln: DecimalInstance;
  unrealizedTotalPln: DecimalInstance;
  unrealizedPriceReturnPln: DecimalInstance;
  unrealizedFxImpactPln: DecimalInstance;
  unrealizedReturnPct: DecimalInstance;
}

interface InternalBucket {
  accountId: string;
  accountName: string;
  instrumentId: string;
  currency: string;
  heldQty: DecimalInstance;
  costBasisNative: DecimalInstance;
  costBasisPln: DecimalInstance;
  realizedCapitalPnlPln: DecimalInstance;
  realizedPriceReturnPln: DecimalInstance;
  realizedFxImpactPln: DecimalInstance;
  realizedCashflowNative: DecimalInstance;
  realizedCashflowPln: DecimalInstance;
  dividendGrossPln: DecimalInstance;
  whtPln: DecimalInstance;
  standaloneFeesPln: DecimalInstance;
  lastExecutedAt: Date | null;
}

function toTimestampMs(value: Date | string | undefined): number {
  if (!value) {
    return 0;
  }
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  if (Number.isNaN(ms)) {
    throw validationError("Invalid transaction timestamp");
  }
  return ms;
}

function toDate(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw validationError("Invalid transaction timestamp");
  }
  return date;
}

function parseNonNegativeDecimal(value: string, pointer: string): DecimalInstance {
  try {
    const parsed = d(value);
    if (parsed.lt(ZERO)) {
      throw validationError(`Expected non-negative decimal for ${pointer}`, [
        { pointer, code: "NEGATIVE_VALUE", message: "Must be >= 0" },
      ]);
    }
    return parsed;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw validationError(`Invalid decimal value for ${pointer}`, [
      { pointer, code: "INVALID_DECIMAL", message: "Invalid decimal string" },
    ]);
  }
}

function parsePositiveDecimal(value: string, pointer: string): DecimalInstance {
  const parsed = parseNonNegativeDecimal(value, pointer);
  if (parsed.lte(ZERO)) {
    throw validationError(`Expected strictly positive decimal for ${pointer}`, [
      { pointer, code: "NON_POSITIVE_VALUE", message: "Must be > 0" },
    ]);
  }
  return parsed;
}

/**
 * Sorts ledger transactions deterministically in chronological replay order:
 * (executedAt ASC, createdAt ASC, id ASC).
 */
export function sortTransactionsChronologically<T extends LedgerTransactionInput>(
  transactions: readonly T[],
): T[] {
  return [...transactions].sort((a, b) => {
    const execDiff = toTimestampMs(a.executedAt) - toTimestampMs(b.executedAt);
    if (execDiff !== 0) {
      return execDiff;
    }
    const createdDiff = toTimestampMs(a.createdAt) - toTimestampMs(b.createdAt);
    if (createdDiff !== 0) {
      return createdDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

function applyBuy(
  bucket: InternalBucket,
  qty: DecimalInstance,
  unitPrice: DecimalInstance,
  fee: DecimalInstance,
  fx: DecimalInstance,
): void {
  if (qty.lte(ZERO)) {
    throw validationError("BUY quantity must be greater than zero", [
      { pointer: "/quantity", code: "NON_POSITIVE_VALUE", message: "Must be > 0" },
    ]);
  }
  const lotCostNative = qty.times(unitPrice).plus(fee);
  const lotCostPln = lotCostNative.times(fx);

  bucket.heldQty = bucket.heldQty.plus(qty);
  bucket.costBasisNative = bucket.costBasisNative.plus(lotCostNative);
  bucket.costBasisPln = bucket.costBasisPln.plus(lotCostPln);
}

function applySell(
  bucket: InternalBucket,
  tx: LedgerTransactionInput,
  qty: DecimalInstance,
  unitPrice: DecimalInstance,
  fee: DecimalInstance,
  fx: DecimalInstance,
): void {
  if (qty.lte(ZERO)) {
    throw validationError("SELL quantity must be greater than zero", [
      { pointer: "/quantity", code: "NON_POSITIVE_VALUE", message: "Must be > 0" },
    ]);
  }
  if (qty.gt(bucket.heldQty)) {
    throw new AppError({
      code: "INSUFFICIENT_HOLDINGS",
      status: 422,
      title: "Insufficient Holdings",
      detail: `Sell quantity ${qty.toFixed(8)} exceeds held balance ${bucket.heldQty.toFixed(8)} at ${toDate(tx.executedAt).toISOString()}.`,
      errors: [
        {
          pointer: "/quantity",
          code: "INSUFFICIENT_HOLDINGS",
          message: `Available holdings at timestamp: ${bucket.heldQty.toFixed(8)}`,
        },
      ],
    });
  }

  const proportion = qty.div(bucket.heldQty);
  const soldCostNative = bucket.costBasisNative.times(proportion);
  const soldCostPln = bucket.costBasisPln.times(proportion);

  const proceedsNative = qty.times(unitPrice).minus(fee);
  const proceedsPln = proceedsNative.times(fx);

  // Exact algebraic decomposition: priceReturn + fxImpact === proceedsPln - soldCostPln
  const realizedPriceReturnPln = proceedsNative.minus(soldCostNative).times(fx);
  const realizedFxImpactPln = soldCostNative.times(fx).minus(soldCostPln);
  const realizedCapitalPnlPln = proceedsPln.minus(soldCostPln);

  bucket.realizedPriceReturnPln =
    bucket.realizedPriceReturnPln.plus(realizedPriceReturnPln);
  bucket.realizedFxImpactPln = bucket.realizedFxImpactPln.plus(realizedFxImpactPln);
  bucket.realizedCapitalPnlPln =
    bucket.realizedCapitalPnlPln.plus(realizedCapitalPnlPln);

  bucket.heldQty = bucket.heldQty.minus(qty);
  if (bucket.heldQty.isZero()) {
    // Clamp basis to exact zero on full liquidation to eliminate division tail residue
    bucket.costBasisNative = ZERO;
    bucket.costBasisPln = ZERO;
  } else {
    bucket.costBasisNative = bucket.costBasisNative.minus(soldCostNative);
    bucket.costBasisPln = bucket.costBasisPln.minus(soldCostPln);
  }
}

function applySplit(bucket: InternalBucket, splitRatioRaw: string | null | undefined): void {
  if (!splitRatioRaw) {
    throw validationError("SPLIT transaction requires a positive splitRatio", [
      { pointer: "/splitRatio", code: "REQUIRED", message: "splitRatio is required" },
    ]);
  }
  const splitRatio = parsePositiveDecimal(splitRatioRaw, "/splitRatio");
  // Cost basis (native & PLN) remains strictly invariant across splits (AC-8)
  bucket.heldQty = bucket.heldQty.times(splitRatio);
}

function applyCashflow(
  bucket: InternalBucket,
  type: "DIVIDEND" | "WHT" | "FEE",
  qty: DecimalInstance,
  unitPrice: DecimalInstance,
  fee: DecimalInstance,
  fx: DecimalInstance,
): void {
  if (type === "DIVIDEND") {
    const netNative = qty.times(unitPrice).minus(fee);
    const netPln = netNative.times(fx);
    bucket.realizedCashflowNative = bucket.realizedCashflowNative.plus(netNative);
    bucket.realizedCashflowPln = bucket.realizedCashflowPln.plus(netPln);
    bucket.dividendGrossPln = bucket.dividendGrossPln.plus(netPln);
    return;
  }

  // WHT and FEE support both (qty * unitPrice + fee) and fee-only entries
  const amountNative = qty.times(unitPrice).plus(fee);
  const amountPln = amountNative.times(fx);
  bucket.realizedCashflowNative = bucket.realizedCashflowNative.minus(amountNative);
  bucket.realizedCashflowPln = bucket.realizedCashflowPln.minus(amountPln);
  if (type === "WHT") {
    bucket.whtPln = bucket.whtPln.plus(amountPln);
  } else {
    bucket.standaloneFeesPln = bucket.standaloneFeesPln.plus(amountPln);
  }
}

/**
 * Replays ledger transactions chronologically per (accountId, instrumentId) using
 * exact fixed-point Weighted Average Cost (WAC) accounting.
 * Throws AppError(422 INSUFFICIENT_HOLDINGS) if any SELL exceeds holdings at its timestamp.
 */
export function replayLedgerPositions(
  transactions: readonly LedgerTransactionInput[],
): LedgerPositionState[] {
  return withSyncSpan(
    "ledger.wac_replay",
    { transactionCount: transactions.length },
    () => {
      const ordered = sortTransactionsChronologically(transactions);
      const buckets = new Map<string, InternalBucket>();

      for (const tx of ordered) {
        const key = `${tx.accountId}::${tx.instrumentId}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = {
            accountId: tx.accountId,
            accountName: tx.accountName ?? "",
            instrumentId: tx.instrumentId,
            currency: tx.currency.trim().toUpperCase(),
            heldQty: ZERO,
            costBasisNative: ZERO,
            costBasisPln: ZERO,
            realizedCapitalPnlPln: ZERO,
            realizedPriceReturnPln: ZERO,
            realizedFxImpactPln: ZERO,
            realizedCashflowNative: ZERO,
            realizedCashflowPln: ZERO,
            dividendGrossPln: ZERO,
            whtPln: ZERO,
            standaloneFeesPln: ZERO,
            lastExecutedAt: null,
          };
          buckets.set(key, bucket);
        }

        const qty = parseNonNegativeDecimal(tx.quantity, "/quantity");
        const unitPrice = parseNonNegativeDecimal(tx.unitPrice, "/unitPrice");
        const fee = parseNonNegativeDecimal(tx.fee, "/fee");
        const fx = parsePositiveDecimal(tx.fxRateToPln, "/fxRateToPln");
        const executedDate = toDate(tx.executedAt);

        switch (tx.type) {
          case "BUY":
            applyBuy(bucket, qty, unitPrice, fee, fx);
            break;
          case "SELL":
            applySell(bucket, tx, qty, unitPrice, fee, fx);
            break;
          case "SPLIT":
            applySplit(bucket, tx.splitRatio);
            break;
          case "DIVIDEND":
          case "WHT":
          case "FEE":
            applyCashflow(bucket, tx.type, qty, unitPrice, fee, fx);
            break;
        }

        bucket.lastExecutedAt = executedDate;
        if (tx.accountName && !bucket.accountName) {
          bucket.accountName = tx.accountName;
        }
      }

      const results: LedgerPositionState[] = [];
      for (const bucket of buckets.values()) {
        const avgUnitCostNative = bucket.heldQty.gt(ZERO)
          ? bucket.costBasisNative.div(bucket.heldQty)
          : ZERO;
        const avgUnitCostPln = bucket.heldQty.gt(ZERO)
          ? bucket.costBasisPln.div(bucket.heldQty)
          : ZERO;

        results.push({
          accountId: bucket.accountId,
          accountName: bucket.accountName,
          instrumentId: bucket.instrumentId,
          currency: bucket.currency,
          heldQty: bucket.heldQty,
          costBasisNative: bucket.costBasisNative,
          costBasisPln: bucket.costBasisPln,
          avgUnitCostNative,
          avgUnitCostPln,
          realizedCapitalPnlPln: bucket.realizedCapitalPnlPln,
          realizedPriceReturnPln: bucket.realizedPriceReturnPln,
          realizedFxImpactPln: bucket.realizedFxImpactPln,
          realizedCashflowNative: bucket.realizedCashflowNative,
          realizedCashflowPln: bucket.realizedCashflowPln,
          dividendGrossPln: bucket.dividendGrossPln,
          whtPln: bucket.whtPln,
          standaloneFeesPln: bucket.standaloneFeesPln,
          lastExecutedAt: bucket.lastExecutedAt,
        });
      }

      return results;
    },
  );
}

/**
 * Validates that a candidate transaction timeline never produces a negative balance
 * at any chronological point (including retroactive backdated edits or deletions).
 */
export function validateLedgerTimeline(
  transactions: readonly LedgerTransactionInput[],
): LedgerPositionState[] {
  return replayLedgerPositions(transactions);
}

/**
 * Computes open-position valuation and exact Price Return vs FX Impact decomposition
 * using fixed-point decimal arithmetic.
 */
export function valuatePosition(
  position: Pick<LedgerPositionState, "heldQty" | "costBasisNative" | "costBasisPln">,
  currentPriceNativeInput: string,
  currentFxToPlnInput: string,
): ValuatedPosition {
  const currentPrice = parseNonNegativeDecimal(
    currentPriceNativeInput,
    "/currentPriceNative",
  );
  const currentFx = parsePositiveDecimal(currentFxToPlnInput, "/currentFxToPln");

  const marketValueNative = position.heldQty.times(currentPrice);
  const marketValuePln = marketValueNative.times(currentFx);
  const unrealizedTotalPln = marketValuePln.minus(position.costBasisPln);
  const unrealizedPriceReturnPln = marketValueNative
    .minus(position.costBasisNative)
    .times(currentFx);
  const unrealizedFxImpactPln = position.costBasisNative
    .times(currentFx)
    .minus(position.costBasisPln);

  const unrealizedReturnPct = position.costBasisPln.gt(ZERO)
    ? unrealizedTotalPln.div(position.costBasisPln).times(ONE.times("100"))
    : ZERO;

  return {
    marketValueNative,
    marketValuePln,
    unrealizedTotalPln,
    unrealizedPriceReturnPln,
    unrealizedFxImpactPln,
    unrealizedReturnPct,
  };
}
