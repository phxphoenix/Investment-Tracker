import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hash as argon2Hash } from "@node-rs/argon2";
import { Pool } from "pg";

export function hasLiveE2eDbEnv(): boolean {
  return Boolean(
    (process.env.TEST_ADMIN_DATABASE_URL || process.env.DIRECT_DATABASE_URL) &&
      (process.env.TEST_DATABASE_URL || process.env.DATABASE_URL) &&
      process.env.BETTER_AUTH_SECRET,
  );
}

export function getAdminDbUrl(): string {
  const url = process.env.TEST_ADMIN_DATABASE_URL ?? process.env.DIRECT_DATABASE_URL;
  if (!url) {
    throw new Error("Missing DIRECT_DATABASE_URL or TEST_ADMIN_DATABASE_URL for E2E seed.");
  }
  return url;
}

export async function createE2ePool(): Promise<Pool> {
  return new Pool({
    connectionString: getAdminDbUrl(),
    max: 2,
    connectionTimeoutMillis: 3_000,
  });
}

export async function seedE2eUser(
  pool: Pool,
  options: {
    email: string;
    password: string;
    name: string;
    role: "USER" | "ADMIN";
    status?: "ACTIVE" | "SUSPENDED" | "PENDING_APPROVAL";
    planTier?: "FREE" | "PRO";
  },
): Promise<{ userId: string; email: string }> {
  const userId = randomUUID();
  const passwordHash = await argon2Hash(options.password, {
    algorithm: 2,
    version: 1,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
  });

  await pool.query(
    `INSERT INTO auth_users (id, email, email_verified, name, role, status, plan_tier, two_factor_enabled)
     VALUES ($1, $2, true, $3, $4, $5, $6, false)`,
    [
      userId,
      options.email,
      options.name,
      options.role,
      options.status ?? "ACTIVE",
      options.planTier ?? "PRO",
    ],
  );

  await pool.query(
    `INSERT INTO auth_accounts (id, user_id, account_id, provider_id, password)
     VALUES ($1, $2, $2, 'credential', $3)`,
    [randomUUID(), userId, passwordHash],
  );

  return { userId, email: options.email };
}

export async function seedE2eInviteCode(
  pool: Pool,
  createdByUserId: string,
): Promise<{ inviteId: string; rawCode: string }> {
  const inviteId = randomUUID();
  const rawCode = `VSTR-E2E-${randomBytes(3).toString("hex").toUpperCase()}`;
  const codeHash = createHash("sha256").update(rawCode).digest("hex");
  const expiresAt = new Date(Date.now() + 7 * 86_400_000);

  await pool.query(
    `INSERT INTO invite_codes (id, code_hash, code_prefix, created_by, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [inviteId, codeHash, rawCode.slice(0, 9), createdByUserId, expiresAt],
  );

  return { inviteId, rawCode };
}

export async function ensureSeededInstrumentAndRates(pool: Pool): Promise<{
  aaplId: string;
  btcId: string;
  cdrId: string;
}> {
  const upsertInst = async (row: {
    isin: string | null;
    ticker: string;
    mic: string;
    name: string;
    assetClass: string;
    listingCountry: string;
    exposureRegion: string;
    currency: string;
  }): Promise<string> => {
    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM instruments WHERE ticker = $1 AND mic = $2 LIMIT 1`,
      [row.ticker, row.mic],
    );
    if (existing.rows[0]?.id) {
      return existing.rows[0].id;
    }
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO instruments (id, isin, ticker, mic, name, asset_class, listing_country, exposure_region, currency, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)
       RETURNING id`,
      [
        randomUUID(),
        row.isin,
        row.ticker,
        row.mic,
        row.name,
        row.assetClass,
        row.listingCountry,
        row.exposureRegion,
        row.currency,
      ],
    );
    return inserted.rows[0]!.id;
  };

  const aaplId = await upsertInst({
    isin: "US0378331005",
    ticker: "AAPL",
    mic: "XNAS",
    name: "Apple Inc.",
    assetClass: "Stocks",
    listingCountry: "US",
    exposureRegion: "United States",
    currency: "USD",
  });
  const btcId = await upsertInst({
    isin: null,
    ticker: "BTC-USD",
    mic: "CRYPTO",
    name: "Bitcoin",
    assetClass: "Cryptocurrencies",
    listingCountry: "GLOBAL",
    exposureRegion: "Global",
    currency: "USD",
  });
  const cdrId = await upsertInst({
    isin: "PLOPTTC00011",
    ticker: "CDR.WA",
    mic: "XWAR",
    name: "CD PROJEKT S.A.",
    assetClass: "Stocks",
    listingCountry: "PL",
    exposureRegion: "Poland",
    currency: "PLN",
  });

  // Upsert fresh + stale sample quotes
  await pool.query(
    `INSERT INTO market_prices (id, instrument_id, price, currency, provider, status, fetched_at)
     VALUES ($1, $2, '240.00000000', 'USD', 'yahoo-finance2', 'FRESH', NOW()),
            ($3, $4, '98000.00000000', 'USD', 'coingecko', 'FRESH', NOW()),
            ($5, $6, '185.00000000', 'PLN', 'yahoo-finance2', 'ERROR', NOW() - INTERVAL '4 hours')
     ON CONFLICT (instrument_id) DO UPDATE
     SET price = EXCLUDED.price, status = EXCLUDED.status, fetched_at = EXCLUDED.fetched_at`,
    [randomUUID(), aaplId, randomUUID(), btcId, randomUUID(), cdrId],
  );

  // Upsert NBP Table A Friday rate for weekend carry-forward verification
  await pool.query(
    `INSERT INTO fx_rates (id, currency_pair, rate_date, rate, source)
     VALUES ($1, 'USD/PLN', '2026-12-04', '3.95000000', 'NBP_TABLE_A')
     ON CONFLICT (currency_pair, rate_date) DO NOTHING`,
    [randomUUID()],
  );

  return { aaplId, btcId, cdrId };
}

export async function cleanupE2eUsers(
  pool: Pool,
  userIds: string[],
): Promise<void> {
  if (userIds.length === 0) {
    return;
  }
  await pool.query(`DELETE FROM admin_audit_logs WHERE admin_id = ANY($1::uuid[]) OR target_user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
  await pool.query(`DELETE FROM corporate_actions WHERE created_by = ANY($1::uuid[])`, [userIds]).catch(() => {});
  await pool.query(`DELETE FROM invite_codes WHERE created_by = ANY($1::uuid[]) OR used_by = ANY($1::uuid[])`, [userIds]).catch(() => {});
  await pool.query(`DELETE FROM transactions WHERE user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
  await pool.query(`DELETE FROM broker_accounts WHERE user_id = ANY($1::uuid[])`, [userIds]).catch(() => {});
  await pool.query(`DELETE FROM auth_users WHERE id = ANY($1::uuid[])`, [userIds]).catch(() => {});
}
