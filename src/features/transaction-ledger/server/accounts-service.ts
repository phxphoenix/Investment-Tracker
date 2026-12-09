import { and, asc, count, eq } from "drizzle-orm";
import type {
  BrokerAccountDto,
  BrokerPreset,
  CreateAccountInput,
  UpdateAccountInput,
} from "@/contracts/accounts";
import {
  getDb,
  withTenantTransactionOn,
  type AppDatabase,
  type DbTransaction,
} from "@/db";
import { brokerAccounts, transactions } from "@/db/schema";
import { conflictError, notFoundError } from "@/lib/errors";
import { extractPgErrorCode } from "./dedup";

function toAccountDto(
  row: {
    id: string;
    name: string;
    brokerPreset: BrokerPreset;
    currency: string;
    createdAt: Date;
  },
  transactionCount = 0,
): BrokerAccountDto {
  return {
    id: row.id,
    name: row.name,
    brokerPreset: row.brokerPreset,
    currency: row.currency,
    createdAt: row.createdAt.toISOString(),
    transactionCount,
  };
}

export async function listAccountsInTx(
  tx: DbTransaction,
  userId: string,
): Promise<BrokerAccountDto[]> {
  const rows = await tx
    .select({
      id: brokerAccounts.id,
      name: brokerAccounts.name,
      brokerPreset: brokerAccounts.brokerPreset,
      currency: brokerAccounts.currency,
      createdAt: brokerAccounts.createdAt,
      txCount: count(transactions.id),
    })
    .from(brokerAccounts)
    .leftJoin(
      transactions,
      and(
        eq(transactions.accountId, brokerAccounts.id),
        eq(transactions.userId, userId),
      ),
    )
    .where(eq(brokerAccounts.userId, userId))
    .groupBy(brokerAccounts.id)
    .orderBy(asc(brokerAccounts.createdAt), asc(brokerAccounts.name));

  return rows.map((row) =>
    toAccountDto(
      {
        id: row.id,
        name: row.name,
        brokerPreset: row.brokerPreset,
        currency: row.currency,
        createdAt: row.createdAt,
      },
      Number(row.txCount),
    ),
  );
}

export async function listAccounts(
  userId: string,
  executor?: AppDatabase,
): Promise<BrokerAccountDto[]> {
  const db = executor ?? getDb();
  return withTenantTransactionOn(db, userId, (tx) =>
    listAccountsInTx(tx, userId),
  );
}

export async function createAccount(
  userId: string,
  input: CreateAccountInput,
  executor?: AppDatabase,
): Promise<BrokerAccountDto> {
  const db = executor ?? getDb();
  const trimmedName = input.name.trim();
  const normalizedName = trimmedName.toLowerCase();

  try {
    return await withTenantTransactionOn(db, userId, async (tx) => {
      const [created] = await tx
        .insert(brokerAccounts)
        .values({
          userId,
          name: trimmedName,
          normalizedName,
          brokerPreset: input.brokerPreset,
          currency: input.currency,
        })
        .returning({
          id: brokerAccounts.id,
          name: brokerAccounts.name,
          brokerPreset: brokerAccounts.brokerPreset,
          currency: brokerAccounts.currency,
          createdAt: brokerAccounts.createdAt,
        });

      if (!created) {
        throw new Error("Failed to insert logical account.");
      }

      return toAccountDto(created, 0);
    });
  } catch (error) {
    if (extractPgErrorCode(error) === "23505") {
      throw conflictError("A logical account with this name already exists.");
    }
    throw error;
  }
}

export async function updateAccount(
  userId: string,
  accountId: string,
  input: UpdateAccountInput,
  executor?: AppDatabase,
): Promise<BrokerAccountDto> {
  const db = executor ?? getDb();
  const trimmedName = input.name.trim();
  const normalizedName = trimmedName.toLowerCase();

  try {
    return await withTenantTransactionOn(db, userId, async (tx) => {
      const [existing] = await tx
        .select({
          id: brokerAccounts.id,
          brokerPreset: brokerAccounts.brokerPreset,
          currency: brokerAccounts.currency,
        })
        .from(brokerAccounts)
        .where(
          and(
            eq(brokerAccounts.id, accountId),
            eq(brokerAccounts.userId, userId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw notFoundError("Logical account not found.");
      }

      const [updated] = await tx
        .update(brokerAccounts)
        .set({
          name: trimmedName,
          normalizedName,
          brokerPreset: input.brokerPreset ?? existing.brokerPreset,
          currency: input.currency ?? existing.currency,
        })
        .where(
          and(
            eq(brokerAccounts.id, accountId),
            eq(brokerAccounts.userId, userId),
          ),
        )
        .returning({
          id: brokerAccounts.id,
          name: brokerAccounts.name,
          brokerPreset: brokerAccounts.brokerPreset,
          currency: brokerAccounts.currency,
          createdAt: brokerAccounts.createdAt,
        });

      if (!updated) {
        throw notFoundError("Logical account not found.");
      }

      const [countRow] = await tx
        .select({ txCount: count(transactions.id) })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, accountId),
            eq(transactions.userId, userId),
          ),
        );

      return toAccountDto(updated, Number(countRow?.txCount ?? 0));
    });
  } catch (error) {
    if (extractPgErrorCode(error) === "23505") {
      throw conflictError("A logical account with this name already exists.");
    }
    throw error;
  }
}

export async function deleteAccount(
  userId: string,
  accountId: string,
  executor?: AppDatabase,
): Promise<{ ok: true; id: string }> {
  const db = executor ?? getDb();

  try {
    return await withTenantTransactionOn(db, userId, async (tx) => {
      const [existing] = await tx
        .select({ id: brokerAccounts.id })
        .from(brokerAccounts)
        .where(
          and(
            eq(brokerAccounts.id, accountId),
            eq(brokerAccounts.userId, userId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw notFoundError("Logical account not found.");
      }

      const [countRow] = await tx
        .select({ txCount: count(transactions.id) })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, accountId),
            eq(transactions.userId, userId),
          ),
        );

      if (Number(countRow?.txCount ?? 0) > 0) {
        throw conflictError(
          "Cannot delete a logical account that contains ledger transactions.",
          "ACCOUNT_NOT_EMPTY",
        );
      }

      const [deleted] = await tx
        .delete(brokerAccounts)
        .where(
          and(
            eq(brokerAccounts.id, accountId),
            eq(brokerAccounts.userId, userId),
          ),
        )
        .returning({ id: brokerAccounts.id });

      if (!deleted) {
        throw notFoundError("Logical account not found.");
      }

      return { ok: true, id: deleted.id };
    });
  } catch (error) {
    if (extractPgErrorCode(error) === "23503") {
      throw conflictError(
        "Cannot delete a logical account that contains ledger transactions.",
        "ACCOUNT_NOT_EMPTY",
      );
    }
    throw error;
  }
}
