import { randomUUID } from "node:crypto";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FxRateAdapter } from "@/contracts/market-data";
import * as schema from "@/db/schema";
import { withTenantTransactionOn } from "@/db/rls";
import { computeCanonicalDedupHash } from "@/features/transaction-ledger/server/dedup";
import {
  createAccount,
  deleteAccount,
  listAccounts,
  updateAccount,
} from "@/features/transaction-ledger/server/accounts-service";
import {
  createTransaction,
  deleteTransaction,
  listTransactions,
  updateTransaction,
} from "@/features/transaction-ledger/server/transactions-service";
import { resolveFxRateForDate } from "@/features/market-data/fx-resolver";
import { AppError } from "@/lib/errors";
import {
  IMPERSONATION_COOKIE_NAME,
  resolvePortfolioPrincipal,
  signImpersonationCookie,
} from "@/lib/auth-guards";

describe("Transaction Ledger dedup hash & auth guard contracts (AC-3, AC-25, AC-27)", () => {
  it("computes deterministic canonical SHA-256 dedup hashes and detects field mutations", () => {
    const base = {
      accountName: "  XTB  ",
      executedAt: "2026-12-06T18:15:00.000Z",
      type: "BUY" as const,
      ticker: "btc-usd",
      mic: "crypto",
      quantity: "0.12345678",
      unitPrice: "21450",
      currency: "usd",
      fee: "4.5",
      splitRatio: null,
    };

    const h1 = computeCanonicalDedupHash(base);
    const h2 = computeCanonicalDedupHash({
      ...base,
      accountName: "xtb",
      ticker: "BTC-USD",
      mic: "CRYPTO",
      quantity: "0.1234567800",
      unitPrice: "21450.00000000",
      currency: "USD",
      fee: "4.50",
    });

    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(h2);

    const hChanged = computeCanonicalDedupHash({
      ...base,
      quantity: "0.12345679",
    });
    expect(hChanged).not.toBe(h1);
  });

  it("rejects ADMIN without support consent (403 ADMIN_CONSENT_REQUIRED) and permits impersonated access with active consent", async () => {
    const adminId = randomUUID();
    const sessionId = randomUUID();
    const targetUserId = randomUUID();
    const consentId = randomUUID();
    const secret = "super-secret-testing-key-for-hmac-32chars";
    const auditWriter = vi.fn(async () => {});

    await expect(
      resolvePortfolioPrincipal({
        session: {
          sessionId,
          user: {
            id: adminId,
            email: "admin@example.com",
            name: "Admin",
            role: "ADMIN",
            status: "ACTIVE",
            planTier: "PRO",
            twoFactorEnabled: true,
          },
        },
        headers: new Headers(),
        requestPath: "/api/transactions",
        secret,
        auditWriter,
        verifyConsentActive: vi.fn(),
      }),
    ).rejects.toMatchObject({ status: 403, code: "ADMIN_CONSENT_REQUIRED" });

    const cookieVal = signImpersonationCookie(
      {
        adminId,
        adminSessionId: sessionId,
        targetUserId,
        targetEmail: "investor@example.com",
        consentId,
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      },
      secret,
    );

    const principal = await resolvePortfolioPrincipal({
      session: {
        sessionId,
        user: {
          id: adminId,
          email: "admin@example.com",
          name: "Admin",
          role: "ADMIN",
          status: "ACTIVE",
          planTier: "PRO",
          twoFactorEnabled: true,
        },
      },
      headers: new Headers({
        cookie: `${IMPERSONATION_COOKIE_NAME}=${encodeURIComponent(cookieVal)}`,
      }),
      requestPath: "/api/accounts",
      secret,
      auditWriter,
      verifyConsentActive: async () => true,
    });

    expect(principal.tenantUserId).toBe(targetUserId);
    expect(principal.isImpersonated).toBe(true);
  });
});

// Live PostgreSQL RLS + CRUD integration suite
const adminConnectionString =
  process.env.TEST_ADMIN_DATABASE_URL ?? process.env.DIRECT_DATABASE_URL;
const runtimeConnectionString =
  process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

async function canConnectPostgres(): Promise<boolean> {
  if (!adminConnectionString || !runtimeConnectionString) {
    return false;
  }
  const probe = new Pool({
    connectionString: adminConnectionString,
    connectionTimeoutMillis: 2_000,
    max: 1,
  });
  try {
    await probe.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await probe.end().catch(() => {});
  }
}

const hasLivePostgres = await canConnectPostgres();
const describePg = hasLivePostgres ? describe : describe.skip;

describePg(
  "PostgreSQL RLS Logical Accounts, Transaction Ledger CRUD & FX Resolve integration (AC-3, AC-5..AC-9, AC-22, AC-28)",
  () => {
    let adminPool: Pool;
    let runtimePool: Pool;
    let runtimeDb: ReturnType<typeof drizzle<typeof schema>>;
    let userAId: string;
    let userBId: string;
    let instCdrId: string;
    let instBtcId: string;
    let instAaplId: string;
    let runTag: string;

    beforeAll(async () => {
      runTag = randomUUID().replace(/-/g, "").slice(0, 10);
      adminPool = new Pool({ connectionString: adminConnectionString, max: 2 });
      const migratorDb = drizzle(adminPool, { schema });
      await migrate(migratorDb, {
        migrationsFolder: path.resolve(process.cwd(), "drizzle"),
      });

      runtimePool = new Pool({ connectionString: runtimeConnectionString, max: 2 });
      runtimeDb = drizzle(runtimePool, { schema });

      userAId = randomUUID();
      userBId = randomUUID();
      instCdrId = randomUUID();
      instBtcId = randomUUID();
      instAaplId = randomUUID();

      await adminPool.query(
        `INSERT INTO auth_users (id, email, name, email_verified, role, status, plan_tier, two_factor_enabled)
         VALUES ($1, $2, 'Ledger User A', true, 'USER', 'ACTIVE', 'PRO', false),
                ($3, $4, 'Ledger User B', true, 'USER', 'ACTIVE', 'FREE', false)`,
        [
          userAId,
          `ledger-a-${runTag}@example.com`,
          userBId,
          `ledger-b-${runTag}@example.com`,
        ],
      );

      await adminPool.query(
        `INSERT INTO instruments (id, isin, ticker, mic, name, asset_class, listing_country, exposure_region, currency, is_active)
         VALUES ($1, 'PLOPTTC00011', $2, 'XWAR', 'CD PROJEKT S.A.', 'Stocks', 'PL', 'Poland', 'PLN', true),
                ($3, null, $4, 'CRYPTO', 'Bitcoin', 'Cryptocurrencies', 'GLOBAL', 'Global', 'USD', true),
                ($5, 'US0378331005', $6, 'XNAS', 'Apple Inc.', 'Stocks', 'US', 'United States', 'USD', true)`,
        [
          instCdrId,
          `CDR-${runTag}`,
          instBtcId,
          `BTC-${runTag}`,
          instAaplId,
          `AAPL-${runTag}`,
        ],
      );

      // Seed Friday 2026-12-04 USD/PLN rate for Sunday 2026-12-06 carry-forward testing
      await adminPool.query(
        `INSERT INTO fx_rates (currency_pair, rate_date, rate, source)
         VALUES ('USD/PLN', '2026-12-04', '3.98420000', 'NBP_TABLE_A')
         ON CONFLICT (currency_pair, rate_date) DO UPDATE SET rate = EXCLUDED.rate`,
      );
    });

    beforeEach(async () => {
      await adminPool.query(
        `DELETE FROM transactions WHERE user_id IN ($1, $2)`,
        [userAId, userBId],
      );
      await adminPool.query(
        `DELETE FROM broker_accounts WHERE user_id IN ($1, $2)`,
        [userAId, userBId],
      );
    });

    afterAll(async () => {
      if (adminPool && userAId && userBId) {
        await adminPool
          .query(`DELETE FROM transactions WHERE user_id IN ($1, $2)`, [userAId, userBId])
          .catch(() => {});
        await adminPool
          .query(`DELETE FROM broker_accounts WHERE user_id IN ($1, $2)`, [userAId, userBId])
          .catch(() => {});
        await adminPool
          .query(`DELETE FROM instruments WHERE id IN ($1, $2, $3)`, [
            instCdrId,
            instBtcId,
            instAaplId,
          ])
          .catch(() => {});
        await adminPool
          .query(`DELETE FROM auth_users WHERE id IN ($1, $2)`, [userAId, userBId])
          .catch(() => {});
      }
      if (runtimePool) await runtimePool.end();
      if (adminPool) await adminPool.end();
    });

    it("supports Logical Accounts CRUD with duplicate guard, non-empty delete 409, and tenant isolation (AC-3, AC-5)", async () => {
      const xtb = await createAccount(
        userAId,
        { name: "XTB", brokerPreset: "XTB", currency: "PLN" },
        runtimeDb,
      );
      expect(xtb.name).toBe("XTB");
      expect(xtb.transactionCount).toBe(0);

      // Duplicate case-insensitive name rejected with 409
      await expect(
        createAccount(
          userAId,
          { name: "  xtb ", brokerPreset: "XTB", currency: "PLN" },
          runtimeDb,
        ),
      ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

      // User B cannot list, rename, or delete User A's account
      const userBAccounts = await listAccounts(userBId, runtimeDb);
      expect(userBAccounts).toHaveLength(0);

      await expect(
        updateAccount(userBId, xtb.id, { name: "Hijacked" }, runtimeDb),
      ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

      await expect(
        deleteAccount(userBId, xtb.id, runtimeDb),
      ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

      // User A can rename own account
      const renamed = await updateAccount(
        userAId,
        xtb.id,
        { name: "XTB Main", brokerPreset: "XTB", currency: "PLN" },
        runtimeDb,
      );
      expect(renamed.name).toBe("XTB Main");

      // Record transaction -> deleteAccount rejects with 409 ACCOUNT_NOT_EMPTY
      const buyTx = await createTransaction(
        userAId,
        {
          accountId: xtb.id,
          instrumentId: instCdrId,
          type: "BUY",
          executedAt: "2026-12-01T10:00:00Z",
          quantity: "5.00000000",
          unitPrice: "150.00",
          currency: "PLN",
          fee: "0",
        },
        { executor: runtimeDb },
      );
      expect(buyTx.fxSource).toBe("IDENTITY_PLN");
      expect(buyTx.fxRateToPln).toBe("1.00000000");

      await expect(deleteAccount(userAId, xtb.id, runtimeDb)).rejects.toMatchObject({
        status: 409,
        code: "ACCOUNT_NOT_EMPTY",
      });

      // Delete transaction -> account becomes empty and deletes cleanly
      await deleteTransaction(userAId, buyTx.id, { executor: runtimeDb });
      const deleted = await deleteAccount(userAId, xtb.id, runtimeDb);
      expect(deleted).toEqual({ ok: true, id: xtb.id });
    });

    it("enforces chronological oversell protection across POST, retroactive PATCH, and DELETE with atomic rollback (AC-6..AC-9, AC-28)", async () => {
      const xtb = await createAccount(
        userAId,
        { name: "XTB", brokerPreset: "XTB", currency: "PLN" },
        runtimeDb,
      );
      const cryptoAcct = await createAccount(
        userAId,
        { name: "Crypto", brokerPreset: "CUSTOM", currency: "USD" },
        runtimeDb,
      );

      // 8-decimal fractional crypto BUY on Sunday auto-resolves Friday NBP carry-forward rate (AC-6, AC-22, AC-28)
      const stubAdapter: FxRateAdapter = {
        fetchRatesForDateRange: async () => [
          { rateDate: "2026-12-04", rate: "3.98420000", source: "NBP_TABLE_A" },
        ],
      };
      const btcBuy = await createTransaction(
        userAId,
        {
          accountId: cryptoAcct.id,
          instrumentId: instBtcId,
          type: "BUY",
          executedAt: "2026-12-06T18:15:00Z",
          quantity: "0.12345678",
          unitPrice: "21450.00",
          currency: "USD",
          fee: "4.50",
        },
        { executor: runtimeDb, fxAdapter: stubAdapter, fetchIfMissing: false },
      );
      expect(btcBuy.quantity).toBe("0.12345678");
      expect(btcBuy.fxRateToPln).toBe("3.98420000");
      expect(btcBuy.fxSource).toBe("NBP_CARRY_FORWARD");

      // BUY 10 AAPL, then 4:1 SPLIT -> 40 units -> SELL 25 succeeds, SELL 16 oversells
      const aaplBuy = await createTransaction(
        userAId,
        {
          accountId: xtb.id,
          instrumentId: instAaplId,
          type: "BUY",
          executedAt: "2026-10-01T10:00:00Z",
          quantity: "10",
          unitPrice: "100.00",
          currency: "USD",
          fxRateToPln: "4.00",
          fee: "0",
        },
        { executor: runtimeDb },
      );

      await createTransaction(
        userAId,
        {
          accountId: xtb.id,
          instrumentId: instAaplId,
          type: "SPLIT",
          executedAt: "2026-10-15T08:00:00Z",
          quantity: "0",
          unitPrice: "0",
          currency: "USD",
          fxRateToPln: "1.00",
          fee: "0",
          splitRatio: "4",
        },
        { executor: runtimeDb },
      );

      const aaplSell = await createTransaction(
        userAId,
        {
          accountId: xtb.id,
          instrumentId: instAaplId,
          type: "SELL",
          executedAt: "2026-11-01T10:00:00Z",
          quantity: "25",
          unitPrice: "30.00",
          currency: "USD",
          fxRateToPln: "3.95",
          fee: "1.00",
        },
        { executor: runtimeDb },
      );
      expect(aaplSell.type).toBe("SELL");

      // Direct oversell SELL 16 (only 15 remaining) -> 422 INSUFFICIENT_HOLDINGS
      await expect(
        createTransaction(
          userAId,
          {
            accountId: xtb.id,
            instrumentId: instAaplId,
            type: "SELL",
            executedAt: "2026-12-01T10:00:00Z",
            quantity: "16",
            unitPrice: "32.00",
            currency: "USD",
            fxRateToPln: "3.98",
            fee: "0",
          },
          { executor: runtimeDb },
        ),
      ).rejects.toMatchObject({ status: 422, code: "INSUFFICIENT_HOLDINGS" });

      // Retroactive PATCH reducing initial BUY from 10 to 5 (5*4=20 < 25 sold) -> 422 INSUFFICIENT_HOLDINGS
      await expect(
        updateTransaction(
          userAId,
          aaplBuy.id,
          { quantity: "5" },
          { executor: runtimeDb },
        ),
      ).rejects.toMatchObject({ status: 422, code: "INSUFFICIENT_HOLDINGS" });

      // Verify aaplBuy stayed 10.00000000 after rollback
      const afterFailedPatch = await withTenantTransactionOn(
        runtimeDb,
        userAId,
        async (tx) =>
          tx
            .select({ quantity: schema.transactions.quantity })
            .from(schema.transactions)
            .where(eq(schema.transactions.id, aaplBuy.id)),
      );
      expect(afterFailedPatch[0]?.quantity).toBe("10.00000000");

      // Deleting aaplBuy while aaplSell exists -> 422 INSUFFICIENT_HOLDINGS
      await expect(
        deleteTransaction(userAId, aaplBuy.id, { executor: runtimeDb }),
      ).rejects.toMatchObject({ status: 422, code: "INSUFFICIENT_HOLDINGS" });

      // Duplicate canonical transaction rejected with 409 CONFLICT
      await expect(
        createTransaction(
          userAId,
          {
            accountId: cryptoAcct.id,
            instrumentId: instBtcId,
            type: "BUY",
            executedAt: "2026-12-06T18:15:00Z",
            quantity: "0.12345678",
            unitPrice: "21450.00",
            currency: "USD",
            fxRateToPln: "3.9842",
            fee: "4.50",
          },
          { executor: runtimeDb },
        ),
      ).rejects.toBeInstanceOf(AppError);

      // User B cannot list, patch, delete, or create in User A's account
      const userBTxs = await listTransactions(userBId, { limit: 50 }, runtimeDb);
      expect(userBTxs.items).toHaveLength(0);

      await expect(
        updateTransaction(
          userBId,
          aaplBuy.id,
          { notes: "tamper" },
          { executor: runtimeDb },
        ),
      ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

      await expect(
        deleteTransaction(userBId, aaplBuy.id, { executor: runtimeDb }),
      ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

      await expect(
        createTransaction(
          userBId,
          {
            accountId: xtb.id,
            instrumentId: instCdrId,
            type: "BUY",
            executedAt: "2026-12-01T10:00:00Z",
            quantity: "1",
            unitPrice: "100",
            currency: "PLN",
            fee: "0",
          },
          { executor: runtimeDb },
        ),
      ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    });

    it("resolves weekend NBP carry-forward FX rates cleanly (AC-22)", async () => {
      const sundayRes = await resolveFxRateForDate(
        runtimeDb,
        "USD",
        "2026-12-06",
        { fetchIfMissing: false },
      );
      expect(sundayRes).toMatchObject({
        currency: "USD",
        requestedDate: "2026-12-06",
        resolvedRateDate: "2026-12-04",
        rateToPln: "3.98420000",
        source: "NBP_CARRY_FORWARD",
        isCarryForward: true,
      });

      const fridayRes = await resolveFxRateForDate(
        runtimeDb,
        "USD",
        "2026-12-04",
        { fetchIfMissing: false },
      );
      expect(fridayRes).toMatchObject({
        source: "NBP_TABLE_A",
        isCarryForward: false,
      });
    });
  },
);
