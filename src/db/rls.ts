import { sql } from "drizzle-orm";
import { forbiddenError } from "@/lib/errors";
import { withSpan } from "@/lib/telemetry";
import { getDb, type AppDatabase } from "./client";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DbTransaction = Parameters<Parameters<AppDatabase["transaction"]>[0]>[0];
export type DbExecutor = AppDatabase | DbTransaction;

export async function withTenantTransactionOn<T>(
  executor: AppDatabase,
  userId: string,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (!UUID_REGEX.test(userId)) {
    throw forbiddenError("Invalid tenant context");
  }
  return withSpan(
    "db.with_tenant_transaction",
    { "db.system": "postgresql" },
    async () =>
      executor.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('app.current_user_id', ${userId}, true)`,
        );
        return fn(tx);
      }),
  );
}

export async function withTenantTransaction<T>(
  userId: string,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  return withTenantTransactionOn(getDb(), userId, fn);
}
