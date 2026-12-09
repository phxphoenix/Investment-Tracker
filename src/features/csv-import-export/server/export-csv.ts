import { asc, eq } from "drizzle-orm";
import type { TransactionDto } from "@/contracts/transactions";
import { withTenantTransaction, withTenantTransactionOn, type AppDatabase } from "@/db";
import { brokerAccounts, instruments, transactions } from "@/db/schema";
import { stringifyCsvRow } from "@/lib/csv-sanitize";

export const UNIVERSAL_CSV_HEADERS = [
  "executed_at",
  "account_name",
  "type",
  "isin",
  "ticker",
  "mic",
  "quantity",
  "unit_price",
  "currency",
  "fx_rate_to_pln",
  "fx_source",
  "fee",
  "split_ratio",
  "notes",
] as const;

export type ExportableTransactionRow = Pick<
  TransactionDto,
  | "executedAt"
  | "accountName"
  | "type"
  | "isin"
  | "ticker"
  | "mic"
  | "quantity"
  | "unitPrice"
  | "currency"
  | "fxRateToPln"
  | "fxSource"
  | "fee"
  | "splitRatio"
  | "notes"
>;

/**
 * Formats ledger transactions into Universal CSV with OWASP formula neutralization (AC-12, AC-16).
 */
export function formatTransactionsAsUniversalCsv(
  rows: readonly ExportableTransactionRow[],
): string {
  const lines: string[] = [stringifyCsvRow(UNIVERSAL_CSV_HEADERS)];

  for (const row of rows) {
    lines.push(
      stringifyCsvRow([
        row.executedAt,
        row.accountName,
        row.type,
        row.isin ?? "",
        row.ticker,
        row.mic ?? "",
        row.quantity,
        row.unitPrice,
        row.currency,
        row.fxRateToPln,
        row.fxSource,
        row.fee,
        row.splitRatio ?? "",
        row.notes ?? "",
      ]),
    );
  }

  return `${lines.join("\n")}\n`;
}

export interface ExportCsvOptions {
  executor?: AppDatabase;
  accountId?: string;
}

/**
 * Exports all (or account-filtered) tenant transactions inside withTenantTransaction(userId)
 * in deterministic chronological order.
 */
export async function exportTransactionsToUniversalCsv(
  userId: string,
  options?: ExportCsvOptions,
): Promise<string> {
  const run = async (
    tx: Parameters<Parameters<typeof withTenantTransaction>[1]>[0],
  ): Promise<string> => {
    const rows = await tx
      .select({
        executedAt: transactions.executedAt,
        accountId: transactions.accountId,
        accountName: brokerAccounts.name,
        type: transactions.type,
        isin: instruments.isin,
        ticker: instruments.ticker,
        mic: instruments.mic,
        quantity: transactions.quantity,
        unitPrice: transactions.unitPrice,
        currency: transactions.currency,
        fxRateToPln: transactions.fxRateToPln,
        fxSource: transactions.fxSource,
        fee: transactions.fee,
        splitRatio: transactions.splitRatio,
        notes: transactions.notes,
      })
      .from(transactions)
      .innerJoin(brokerAccounts, eq(transactions.accountId, brokerAccounts.id))
      .innerJoin(instruments, eq(transactions.instrumentId, instruments.id))
      .where(eq(transactions.userId, userId))
      .orderBy(
        asc(transactions.executedAt),
        asc(transactions.createdAt),
        asc(transactions.id),
      );

    const filtered = options?.accountId
      ? rows.filter((r) => r.accountId === options.accountId)
      : rows;

    return formatTransactionsAsUniversalCsv(
      filtered.map((r) => ({
        executedAt: r.executedAt.toISOString(),
        accountName: r.accountName,
        type: r.type,
        isin: r.isin,
        ticker: r.ticker,
        mic: r.mic,
        quantity: r.quantity,
        unitPrice: r.unitPrice,
        currency: r.currency,
        fxRateToPln: r.fxRateToPln,
        fxSource: r.fxSource,
        fee: r.fee,
        splitRatio: r.splitRatio,
        notes: r.notes,
      })),
    );
  };

  if (options?.executor) {
    return withTenantTransactionOn(options.executor, userId, run);
  }
  return withTenantTransaction(userId, run);
}
