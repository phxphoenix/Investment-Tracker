import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lt, or, type SQL } from "drizzle-orm";
import type { BrokerAccountDto } from "@/contracts/accounts";
import type { AssetClass } from "@/contracts/instruments";
import type { FxRateAdapter } from "@/contracts/market-data";
import type {
  CreateTransactionInput,
  FxResolutionSource,
  ListTransactionsQuery,
  TransactionDto,
  TransactionType,
  UpdateTransactionInput,
} from "@/contracts/transactions";
import {
  getDb,
  withTenantTransactionOn,
  type AppDatabase,
  type DbTransaction,
} from "@/db";
import { brokerAccounts, instruments, transactions } from "@/db/schema";
import {
  replayLedgerPositions,
  validateLedgerTimeline,
  type LedgerTransactionInput,
} from "@/features/ledger-engine/wac-replay";
import { resolveFxRateForDate } from "@/features/market-data/fx-resolver";
import { ZERO, d, formatFixed8 } from "@/lib/decimal";
import { conflictError, notFoundError, validationError } from "@/lib/errors";
import { listAccountsInTx } from "./accounts-service";
import { computeCanonicalDedupHash, extractPgErrorCode } from "./dedup";

export interface LedgerInstrumentOption {
  id: string;
  ticker: string;
  mic: string;
  isin: string | null;
  name: string;
  currency: string;
  assetClass: AssetClass;
}

export interface TransactionServiceOptions {
  executor?: AppDatabase;
  fxAdapter?: FxRateAdapter;
  fetchIfMissing?: boolean;
}

interface TransactionCursorPayload {
  executedAt: string;
  createdAt: string;
  id: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(payload: TransactionCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(rawCursor: string): {
  executedAt: Date;
  createdAt: Date;
  id: string;
} {
  try {
    const parsed = JSON.parse(
      Buffer.from(rawCursor, "base64url").toString("utf8"),
    ) as Partial<TransactionCursorPayload>;
    if (
      !parsed.executedAt ||
      !parsed.createdAt ||
      !parsed.id ||
      !UUID_REGEX.test(parsed.id)
    ) {
      throw new Error("Invalid cursor fields");
    }
    const executedAt = new Date(parsed.executedAt);
    const createdAt = new Date(parsed.createdAt);
    if (Number.isNaN(executedAt.getTime()) || Number.isNaN(createdAt.getTime())) {
      throw new Error("Invalid cursor timestamps");
    }
    return { executedAt, createdAt, id: parsed.id };
  } catch {
    throw validationError("Invalid pagination cursor.", [
      { pointer: "/cursor", code: "INVALID_CURSOR", message: "Malformed cursor" },
    ]);
  }
}

function validateMergedTransactionSemantics(params: {
  type: TransactionType;
  quantity: string;
  unitPrice: string;
  fee: string;
  fxRateToPln: string;
  splitRatio: string | null;
}): {
  quantity: string;
  unitPrice: string;
  fee: string;
  fxRateToPln: string;
  splitRatio: string | null;
} {
  const qty = d(params.quantity);
  const price = d(params.unitPrice);
  const fee = d(params.fee);
  const fx = d(params.fxRateToPln);

  if (qty.lt(ZERO)) {
    throw validationError("Quantity cannot be negative.", [
      { pointer: "/quantity", code: "NEGATIVE_VALUE", message: "Must be >= 0" },
    ]);
  }
  if ((params.type === "BUY" || params.type === "SELL") && qty.lte(ZERO)) {
    throw validationError(
      `Quantity must be greater than 0 for ${params.type} transactions.`,
      [{ pointer: "/quantity", code: "NON_POSITIVE_VALUE", message: "Must be > 0" }],
    );
  }
  if (price.lt(ZERO)) {
    throw validationError("Unit price cannot be negative.", [
      { pointer: "/unitPrice", code: "NEGATIVE_VALUE", message: "Must be >= 0" },
    ]);
  }
  if (fee.lt(ZERO)) {
    throw validationError("Fee cannot be negative.", [
      { pointer: "/fee", code: "NEGATIVE_VALUE", message: "Must be >= 0" },
    ]);
  }
  if (fx.lte(ZERO)) {
    throw validationError("FX rate to PLN must be strictly positive.", [
      { pointer: "/fxRateToPln", code: "NON_POSITIVE_VALUE", message: "Must be > 0" },
    ]);
  }

  let normalizedSplit: string | null = null;
  if (params.type === "SPLIT") {
    if (!params.splitRatio) {
      throw validationError("splitRatio is required for SPLIT transactions.", [
        { pointer: "/splitRatio", code: "REQUIRED", message: "splitRatio is required" },
      ]);
    }
    const ratio = d(params.splitRatio);
    if (ratio.lte(ZERO)) {
      throw validationError("splitRatio must be strictly positive.", [
        { pointer: "/splitRatio", code: "NON_POSITIVE_VALUE", message: "Must be > 0" },
      ]);
    }
    normalizedSplit = formatFixed8(ratio);
  } else if (params.splitRatio) {
    const ratio = d(params.splitRatio);
    if (ratio.lte(ZERO)) {
      throw validationError("splitRatio must be strictly positive.", [
        { pointer: "/splitRatio", code: "NON_POSITIVE_VALUE", message: "Must be > 0" },
      ]);
    }
    normalizedSplit = formatFixed8(ratio);
  }

  return {
    quantity: formatFixed8(qty),
    unitPrice: formatFixed8(price),
    fee: formatFixed8(fee),
    fxRateToPln: formatFixed8(fx),
    splitRatio: normalizedSplit,
  };
}

async function resolveFxForTransaction(
  tx: DbTransaction,
  currency: string,
  executedAt: Date,
  explicitFxRate: string | undefined,
  explicitFxSource: FxResolutionSource | undefined,
  options?: TransactionServiceOptions,
): Promise<{ fxRateToPln: string; fxSource: FxResolutionSource }> {
  const normalizedCurrency = currency.trim().toUpperCase();
  if (normalizedCurrency === "PLN") {
    return {
      fxRateToPln: "1.00000000",
      fxSource: "IDENTITY_PLN",
    };
  }

  if (explicitFxRate !== undefined) {
    return {
      fxRateToPln: formatFixed8(explicitFxRate),
      fxSource: explicitFxSource ?? "MANUAL",
    };
  }

  const isoDate = executedAt.toISOString().slice(0, 10);
  const resolved = await resolveFxRateForDate(tx, normalizedCurrency, isoDate, {
    fxAdapter: options?.fxAdapter,
    fetchIfMissing: options?.fetchIfMissing,
  });

  return {
    fxRateToPln: resolved.rateToPln,
    fxSource: resolved.source,
  };
}

async function lockAccountsForUpdate(
  tx: DbTransaction,
  userId: string,
  accountIds: readonly string[],
): Promise<Map<string, { id: string; name: string }>> {
  const uniqueIds = [...new Set(accountIds)].sort((a, b) => a.localeCompare(b));
  const rows = await tx
    .select({
      id: brokerAccounts.id,
      name: brokerAccounts.name,
    })
    .from(brokerAccounts)
    .where(
      and(
        eq(brokerAccounts.userId, userId),
        inArray(brokerAccounts.id, uniqueIds),
      ),
    )
    .orderBy(asc(brokerAccounts.id))
    .for("update");

  return new Map(rows.map((r) => [r.id, r]));
}

async function fetchBucketTimeline(
  tx: DbTransaction,
  userId: string,
  accountId: string,
  instrumentId: string,
): Promise<LedgerTransactionInput[]> {
  const rows = await tx
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      instrumentId: transactions.instrumentId,
      type: transactions.type,
      executedAt: transactions.executedAt,
      createdAt: transactions.createdAt,
      quantity: transactions.quantity,
      unitPrice: transactions.unitPrice,
      currency: transactions.currency,
      fxRateToPln: transactions.fxRateToPln,
      fee: transactions.fee,
      splitRatio: transactions.splitRatio,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.accountId, accountId),
        eq(transactions.instrumentId, instrumentId),
      ),
    );

  return rows;
}

function toTransactionDto(row: {
  id: string;
  accountId: string;
  accountName: string;
  instrumentId: string;
  ticker: string;
  mic: string;
  isin: string | null;
  instrumentName: string;
  type: TransactionType;
  executedAt: Date;
  quantity: string;
  unitPrice: string;
  currency: string;
  fxRateToPln: string;
  fxSource: FxResolutionSource;
  fee: string;
  splitRatio: string | null;
  notes: string | null;
  createdAt: Date;
}): TransactionDto {
  return {
    id: row.id,
    accountId: row.accountId,
    accountName: row.accountName,
    instrumentId: row.instrumentId,
    ticker: row.ticker,
    mic: row.mic,
    isin: row.isin,
    instrumentName: row.instrumentName,
    type: row.type,
    executedAt: row.executedAt.toISOString(),
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    currency: row.currency,
    fxRateToPln: row.fxRateToPln,
    fxSource: row.fxSource,
    fee: row.fee,
    splitRatio: row.splitRatio,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listTransactionsInTx(
  tx: DbTransaction,
  userId: string,
  query: ListTransactionsQuery,
): Promise<{ items: TransactionDto[]; nextCursor: string | null }> {
  const conditions: SQL[] = [eq(transactions.userId, userId)];

  if (query.accountId) {
    conditions.push(eq(transactions.accountId, query.accountId));
  }
  if (query.instrumentId) {
    conditions.push(eq(transactions.instrumentId, query.instrumentId));
  }
  if (query.type) {
    conditions.push(eq(transactions.type, query.type));
  }
  if (query.cursor) {
    const c = decodeCursor(query.cursor);
    const cursorFilter = or(
      lt(transactions.executedAt, c.executedAt),
      and(
        eq(transactions.executedAt, c.executedAt),
        lt(transactions.createdAt, c.createdAt),
      ),
      and(
        eq(transactions.executedAt, c.executedAt),
        eq(transactions.createdAt, c.createdAt),
        lt(transactions.id, c.id),
      ),
    );
    if (cursorFilter) {
      conditions.push(cursorFilter);
    }
  }

  const rows = await tx
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountName: brokerAccounts.name,
      instrumentId: transactions.instrumentId,
      ticker: instruments.ticker,
      mic: instruments.mic,
      isin: instruments.isin,
      instrumentName: instruments.name,
      type: transactions.type,
      executedAt: transactions.executedAt,
      quantity: transactions.quantity,
      unitPrice: transactions.unitPrice,
      currency: transactions.currency,
      fxRateToPln: transactions.fxRateToPln,
      fxSource: transactions.fxSource,
      fee: transactions.fee,
      splitRatio: transactions.splitRatio,
      notes: transactions.notes,
      createdAt: transactions.createdAt,
    })
    .from(transactions)
    .innerJoin(
      brokerAccounts,
      and(
        eq(transactions.accountId, brokerAccounts.id),
        eq(brokerAccounts.userId, userId),
      ),
    )
    .innerJoin(instruments, eq(transactions.instrumentId, instruments.id))
    .where(and(...conditions))
    .orderBy(
      desc(transactions.executedAt),
      desc(transactions.createdAt),
      desc(transactions.id),
    )
    .limit(query.limit + 1);

  const hasMore = rows.length > query.limit;
  const sliced = hasMore ? rows.slice(0, query.limit) : rows;
  const lastRow = hasMore ? sliced[sliced.length - 1] : undefined;

  return {
    items: sliced.map(toTransactionDto),
    nextCursor: lastRow
      ? encodeCursor({
          executedAt: lastRow.executedAt.toISOString(),
          createdAt: lastRow.createdAt.toISOString(),
          id: lastRow.id,
        })
      : null,
  };
}

export async function listTransactions(
  userId: string,
  query: ListTransactionsQuery,
  executor?: AppDatabase,
): Promise<{ items: TransactionDto[]; nextCursor: string | null }> {
  const db = executor ?? getDb();
  return withTenantTransactionOn(db, userId, (tx) =>
    listTransactionsInTx(tx, userId, query),
  );
}

export async function createTransaction(
  userId: string,
  input: CreateTransactionInput,
  options?: TransactionServiceOptions,
): Promise<TransactionDto> {
  const db = options?.executor ?? getDb();
  const executedDate = new Date(input.executedAt);

  try {
    return await withTenantTransactionOn(db, userId, async (tx) => {
      const lockedAccounts = await lockAccountsForUpdate(tx, userId, [
        input.accountId,
      ]);
      const account = lockedAccounts.get(input.accountId);
      if (!account) {
        throw notFoundError("Logical account not found.");
      }

      const [instrument] = await tx
        .select({
          id: instruments.id,
          ticker: instruments.ticker,
          mic: instruments.mic,
          isin: instruments.isin,
          name: instruments.name,
        })
        .from(instruments)
        .where(eq(instruments.id, input.instrumentId))
        .limit(1);

      if (!instrument) {
        throw notFoundError("Instrument not found.");
      }

      const fx = await resolveFxForTransaction(
        tx,
        input.currency,
        executedDate,
        input.fxRateToPln,
        input.fxSource,
        options,
      );

      const normalized = validateMergedTransactionSemantics({
        type: input.type,
        quantity: input.quantity,
        unitPrice: input.unitPrice,
        fee: input.fee ?? "0",
        fxRateToPln: fx.fxRateToPln,
        splitRatio: input.splitRatio ?? null,
      });

      const candidateId = randomUUID();
      const now = new Date();
      const existingTimeline = await fetchBucketTimeline(
        tx,
        userId,
        input.accountId,
        input.instrumentId,
      );

      validateLedgerTimeline([
        ...existingTimeline,
        {
          id: candidateId,
          accountId: input.accountId,
          instrumentId: input.instrumentId,
          type: input.type,
          executedAt: executedDate,
          createdAt: now,
          quantity: normalized.quantity,
          unitPrice: normalized.unitPrice,
          currency: input.currency,
          fxRateToPln: normalized.fxRateToPln,
          fee: normalized.fee,
          splitRatio: normalized.splitRatio,
        },
      ]);

      const dedupHash = computeCanonicalDedupHash({
        accountName: account.name,
        executedAt: executedDate,
        type: input.type,
        ticker: instrument.ticker,
        mic: instrument.mic,
        quantity: normalized.quantity,
        unitPrice: normalized.unitPrice,
        currency: input.currency,
        fee: normalized.fee,
        splitRatio: normalized.splitRatio,
      });

      const [inserted] = await tx
        .insert(transactions)
        .values({
          id: candidateId,
          userId,
          accountId: input.accountId,
          instrumentId: input.instrumentId,
          type: input.type,
          executedAt: executedDate,
          quantity: normalized.quantity,
          unitPrice: normalized.unitPrice,
          currency: input.currency,
          fxRateToPln: normalized.fxRateToPln,
          fxSource: fx.fxSource,
          fee: normalized.fee,
          splitRatio: normalized.splitRatio,
          dedupHash,
          notes: input.notes?.trim() ? input.notes.trim() : null,
          createdAt: now,
        })
        .returning();

      if (!inserted) {
        throw new Error("Failed to insert transaction.");
      }

      return toTransactionDto({
        ...inserted,
        accountName: account.name,
        ticker: instrument.ticker,
        mic: instrument.mic,
        isin: instrument.isin,
        instrumentName: instrument.name,
      });
    });
  } catch (error) {
    if (extractPgErrorCode(error) === "23505") {
      throw conflictError(
        "A duplicate transaction with identical canonical fields already exists.",
      );
    }
    throw error;
  }
}

export async function updateTransaction(
  userId: string,
  transactionId: string,
  input: UpdateTransactionInput,
  options?: TransactionServiceOptions,
): Promise<TransactionDto> {
  const db = options?.executor ?? getDb();

  try {
    return await withTenantTransactionOn(db, userId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.id, transactionId),
            eq(transactions.userId, userId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw notFoundError("Transaction not found.");
      }

      const targetAccountId = input.accountId ?? existing.accountId;
      const targetInstrumentId = input.instrumentId ?? existing.instrumentId;
      const lockedAccounts = await lockAccountsForUpdate(tx, userId, [
        existing.accountId,
        targetAccountId,
      ]);

      const targetAccount = lockedAccounts.get(targetAccountId);
      if (!targetAccount) {
        throw notFoundError("Target logical account not found.");
      }

      const [targetInstrument] = await tx
        .select({
          id: instruments.id,
          ticker: instruments.ticker,
          mic: instruments.mic,
          isin: instruments.isin,
          name: instruments.name,
        })
        .from(instruments)
        .where(eq(instruments.id, targetInstrumentId))
        .limit(1);

      if (!targetInstrument) {
        throw notFoundError("Target instrument not found.");
      }

      const nextType = input.type ?? existing.type;
      const nextExecutedAt = input.executedAt
        ? new Date(input.executedAt)
        : existing.executedAt;
      const nextCurrency = input.currency ?? existing.currency;

      const currencyOrDateChanged =
        nextCurrency !== existing.currency ||
        nextExecutedAt.getTime() !== existing.executedAt.getTime();

      let fxRateToPln = existing.fxRateToPln;
      let fxSource: FxResolutionSource = existing.fxSource;

      if (input.fxRateToPln !== undefined || currencyOrDateChanged) {
        const resolved = await resolveFxForTransaction(
          tx,
          nextCurrency,
          nextExecutedAt,
          input.fxRateToPln,
          input.fxSource,
          options,
        );
        fxRateToPln = resolved.fxRateToPln;
        fxSource = resolved.fxSource;
      } else if (input.fxSource !== undefined) {
        fxSource = input.fxSource;
      }

      const rawSplit =
        input.splitRatio !== undefined
          ? input.splitRatio
          : nextType === "SPLIT"
            ? existing.splitRatio
            : null;

      const normalized = validateMergedTransactionSemantics({
        type: nextType,
        quantity: input.quantity ?? existing.quantity,
        unitPrice: input.unitPrice ?? existing.unitPrice,
        fee: input.fee ?? existing.fee,
        fxRateToPln,
        splitRatio: rawSplit,
      });

      const nextNotes =
        input.notes !== undefined
          ? input.notes?.trim()
            ? input.notes.trim()
            : null
          : existing.notes;

      const bucketMoved =
        targetAccountId !== existing.accountId ||
        targetInstrumentId !== existing.instrumentId;

      if (bucketMoved) {
        const oldBucket = await fetchBucketTimeline(
          tx,
          userId,
          existing.accountId,
          existing.instrumentId,
        );
        validateLedgerTimeline(oldBucket.filter((t) => t.id !== existing.id));
      }

      const targetBucket = await fetchBucketTimeline(
        tx,
        userId,
        targetAccountId,
        targetInstrumentId,
      );
      const updatedCandidate: LedgerTransactionInput = {
        id: existing.id,
        accountId: targetAccountId,
        instrumentId: targetInstrumentId,
        type: nextType,
        executedAt: nextExecutedAt,
        createdAt: existing.createdAt,
        quantity: normalized.quantity,
        unitPrice: normalized.unitPrice,
        currency: nextCurrency,
        fxRateToPln: normalized.fxRateToPln,
        fee: normalized.fee,
        splitRatio: normalized.splitRatio,
      };
      const candidateTimeline = bucketMoved
        ? [...targetBucket, updatedCandidate]
        : targetBucket.map((t) => (t.id === existing.id ? updatedCandidate : t));

      validateLedgerTimeline(candidateTimeline);

      const dedupHash = computeCanonicalDedupHash({
        accountName: targetAccount.name,
        executedAt: nextExecutedAt,
        type: nextType,
        ticker: targetInstrument.ticker,
        mic: targetInstrument.mic,
        quantity: normalized.quantity,
        unitPrice: normalized.unitPrice,
        currency: nextCurrency,
        fee: normalized.fee,
        splitRatio: normalized.splitRatio,
      });

      const [updated] = await tx
        .update(transactions)
        .set({
          accountId: targetAccountId,
          instrumentId: targetInstrumentId,
          type: nextType,
          executedAt: nextExecutedAt,
          quantity: normalized.quantity,
          unitPrice: normalized.unitPrice,
          currency: nextCurrency,
          fxRateToPln: normalized.fxRateToPln,
          fxSource,
          fee: normalized.fee,
          splitRatio: normalized.splitRatio,
          dedupHash,
          notes: nextNotes,
        })
        .where(
          and(
            eq(transactions.id, transactionId),
            eq(transactions.userId, userId),
          ),
        )
        .returning();

      if (!updated) {
        throw notFoundError("Transaction not found.");
      }

      return toTransactionDto({
        ...updated,
        accountName: targetAccount.name,
        ticker: targetInstrument.ticker,
        mic: targetInstrument.mic,
        isin: targetInstrument.isin,
        instrumentName: targetInstrument.name,
      });
    });
  } catch (error) {
    if (extractPgErrorCode(error) === "23505") {
      throw conflictError(
        "A duplicate transaction with identical canonical fields already exists.",
      );
    }
    throw error;
  }
}

export async function deleteTransaction(
  userId: string,
  transactionId: string,
  options?: TransactionServiceOptions,
): Promise<{ ok: true; id: string }> {
  const db = options?.executor ?? getDb();

  return withTenantTransactionOn(db, userId, async (tx) => {
    const [existing] = await tx
      .select({
        id: transactions.id,
        accountId: transactions.accountId,
        instrumentId: transactions.instrumentId,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.id, transactionId),
          eq(transactions.userId, userId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw notFoundError("Transaction not found.");
    }

    await lockAccountsForUpdate(tx, userId, [existing.accountId]);

    const timeline = await fetchBucketTimeline(
      tx,
      userId,
      existing.accountId,
      existing.instrumentId,
    );
    validateLedgerTimeline(timeline.filter((t) => t.id !== existing.id));

    const [deleted] = await tx
      .delete(transactions)
      .where(
        and(
          eq(transactions.id, transactionId),
          eq(transactions.userId, userId),
        ),
      )
      .returning({ id: transactions.id });

    if (!deleted) {
      throw notFoundError("Transaction not found.");
    }

    return { ok: true, id: deleted.id };
  });
}

export async function listLedgerPageData(
  userId: string,
  options?: { executor?: AppDatabase },
): Promise<{
  accounts: BrokerAccountDto[];
  transactions: TransactionDto[];
  nextCursor: string | null;
  instruments: LedgerInstrumentOption[];
  heldQuantities: Record<string, string>;
}> {
  const db = options?.executor ?? getDb();

  return withTenantTransactionOn(db, userId, async (tx) => {
    const [accounts, txPage, allTxForPositions, instrumentRows] =
      await Promise.all([
        listAccountsInTx(tx, userId),
        listTransactionsInTx(tx, userId, { limit: 100 }),
        tx
          .select({
            id: transactions.id,
            accountId: transactions.accountId,
            instrumentId: transactions.instrumentId,
            type: transactions.type,
            executedAt: transactions.executedAt,
            createdAt: transactions.createdAt,
            quantity: transactions.quantity,
            unitPrice: transactions.unitPrice,
            currency: transactions.currency,
            fxRateToPln: transactions.fxRateToPln,
            fee: transactions.fee,
            splitRatio: transactions.splitRatio,
          })
          .from(transactions)
          .where(eq(transactions.userId, userId)),
        tx
          .select({
            id: instruments.id,
            ticker: instruments.ticker,
            mic: instruments.mic,
            isin: instruments.isin,
            name: instruments.name,
            currency: instruments.currency,
            assetClass: instruments.assetClass,
          })
          .from(instruments)
          .where(eq(instruments.isActive, true))
          .orderBy(asc(instruments.ticker), asc(instruments.mic)),
      ]);

    const positions = replayLedgerPositions(allTxForPositions);
    const heldQuantities: Record<string, string> = {};
    for (const pos of positions) {
      if (pos.heldQty.gt(ZERO)) {
        heldQuantities[`${pos.accountId}::${pos.instrumentId}`] = formatFixed8(
          pos.heldQty,
        );
      }
    }

    return {
      accounts,
      transactions: txPage.items,
      nextCursor: txPage.nextCursor,
      instruments: instrumentRows,
      heldQuantities,
    };
  });
}
