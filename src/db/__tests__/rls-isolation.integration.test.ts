import { randomUUID } from "node:crypto";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { withTenantTransactionOn } from "@/db/rls";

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

describePg("PostgreSQL 18 RLS & fixed-point numeric integration (AC-3, AC-26, AC-28)", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let runtimeDb: ReturnType<typeof drizzle<typeof schema>>;
  let testSchemaName: string;
  let userAId: string;
  let userBId: string;
  let instrumentId: string;

  beforeAll(async () => {
    testSchemaName = `test_rls_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    adminPool = new Pool({ connectionString: adminConnectionString, max: 2 });
    const migratorDb = drizzle(adminPool, { schema });

    await migrate(migratorDb, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });

    // Enforce max: 1 on runtimePool to verify pool reuse never leaks tenant context
    runtimePool = new Pool({ connectionString: runtimeConnectionString, max: 1 });
    runtimeDb = drizzle(runtimePool, { schema });

    userAId = randomUUID();
    userBId = randomUUID();
    instrumentId = randomUUID();

    await adminPool.query(
      `INSERT INTO auth_users (id, email, name, email_verified, role, status, plan_tier, two_factor_enabled)
       VALUES ($1, $2, 'User A', true, 'USER', 'ACTIVE', 'FREE', false),
              ($3, $4, 'User B', true, 'USER', 'ACTIVE', 'FREE', false)`,
      [
        userAId,
        `user-a-${testSchemaName}@example.com`,
        userBId,
        `user-b-${testSchemaName}@example.com`,
      ],
    );

    await adminPool.query(
      `INSERT INTO instruments (id, isin, ticker, mic, name, asset_class, listing_country, exposure_region, currency, is_active)
       VALUES ($1, 'BTC-USD', $2, 'CRYPTO', 'Bitcoin', 'Cryptocurrencies', 'GLOBAL', 'Global', 'USD', true)`,
      [instrumentId, `BTC-${testSchemaName.slice(-6)}`],
    );
  });

  afterAll(async () => {
    if (adminPool && userAId && userBId) {
      await adminPool
        .query("DELETE FROM transactions WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM broker_accounts WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM instruments WHERE id = $1", [instrumentId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM auth_users WHERE id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
    }
    if (runtimePool) await runtimePool.end();
    if (adminPool) await adminPool.end();
  });

  it("enforces cross-tenant isolation, unset context fail-closed, max:1 pool hygiene, and 8-decimal numeric round-trip", async () => {
    const accountAId = randomUUID();
    const accountBId = randomUUID();

    await withTenantTransactionOn(runtimeDb, userAId, async (tx) => {
      await tx.insert(schema.brokerAccounts).values({
        id: accountAId,
        userId: userAId,
        name: "XTB A",
        normalizedName: "xtb a",
        brokerPreset: "XTB",
        currency: "PLN",
      });

      await tx.insert(schema.transactions).values({
        id: randomUUID(),
        userId: userAId,
        accountId: accountAId,
        instrumentId,
        type: "BUY",
        executedAt: new Date("2026-06-01T10:00:00Z"),
        quantity: "0.12345678",
        unitPrice: "250000.00000000",
        currency: "USD",
        fxRateToPln: "3.98420000",
        fxSource: "NBP_TABLE_A",
        fee: "0.00000000",
        dedupHash: `hash-a-${randomUUID()}`,
      });
    });

    await withTenantTransactionOn(runtimeDb, userBId, async (tx) => {
      await tx.insert(schema.brokerAccounts).values({
        id: accountBId,
        userId: userBId,
        name: "XTB B",
        normalizedName: "xtb b",
        brokerPreset: "XTB",
        currency: "PLN",
      });
    });

    // User A cannot read User B's account even by primary key
    const readAsA = await withTenantTransactionOn(runtimeDb, userAId, async (tx) =>
      tx.select().from(schema.brokerAccounts).where(eq(schema.brokerAccounts.id, accountBId)),
    );
    expect(readAsA).toHaveLength(0);

    // User A cannot insert a row claiming userId = userBId (PostgreSQL RLS 42501)
    await expect(
      withTenantTransactionOn(runtimeDb, userAId, async (tx) =>
        tx.insert(schema.brokerAccounts).values({
          id: randomUUID(),
          userId: userBId,
          name: "Spoofed B",
          normalizedName: "spoofed b",
          brokerPreset: "CUSTOM",
          currency: "PLN",
        }),
      ),
    ).rejects.toMatchObject({ code: "42501" });

    // Unset context outside withTenantTransaction fails closed (0 rows)
    const unsetRead = await runtimeDb
      .select()
      .from(schema.brokerAccounts)
      .where(eq(schema.brokerAccounts.userId, userAId));
    expect(unsetRead).toHaveLength(0);

    // Sequential reuse on max: 1 pool restores User A context cleanly and preserves 8-decimal numeric strings
    const userATxs = await withTenantTransactionOn(runtimeDb, userAId, async (tx) =>
      tx
        .select({
          quantity: schema.transactions.quantity,
          unitPrice: schema.transactions.unitPrice,
        })
        .from(schema.transactions),
    );
    expect(userATxs).toHaveLength(1);
    expect(userATxs[0]?.quantity).toBe("0.12345678");
    expect(userATxs[0]?.unitPrice).toBe("250000.00000000");
  });

  it("enforces admin_audit_logs append-only immutability", async () => {
    const auditId = randomUUID();
    await adminPool.query(
      `INSERT INTO admin_audit_logs (id, admin_id, action, resource_type, resource_id, metadata_json, ip_hash)
       VALUES ($1, $2, 'TEST_ACTION', 'system', 'none', '{}'::jsonb, 'hash')`,
      [auditId, userAId],
    );

    await expect(
      adminPool.query(`UPDATE admin_audit_logs SET action = 'TAMPERED' WHERE id = $1`, [auditId]),
    ).rejects.toThrow();
    await expect(
      adminPool.query(`DELETE FROM admin_audit_logs WHERE id = $1`, [auditId]),
    ).rejects.toThrow();

    await expect(
      runtimeDb.execute(sql`DELETE FROM admin_audit_logs WHERE id = ${auditId}`),
    ).rejects.toThrow();
  });
});
