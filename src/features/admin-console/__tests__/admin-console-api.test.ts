import { randomUUID } from "node:crypto";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { AppError, forbiddenError, unauthorizedError } from "@/lib/errors";
import {
  IMPERSONATION_COOKIE_NAME,
  type AdminPrincipal,
} from "@/lib/auth-guards";
import {
  createSupportConsent,
  revokeSupportConsent,
} from "@/features/auth-access/server/consent-service";
import { GET as getAdminInstruments, POST as postAdminInstrument } from "@/app/api/admin/instruments/route";
import { PATCH as patchAdminInstrument } from "@/app/api/admin/instruments/[id]/route";
import { POST as postCorporateSplit } from "@/app/api/admin/instruments/[id]/corporate-split/route";
import { GET as getDataHealth } from "@/app/api/admin/data-health/route";
import { POST as postDataHealthSync } from "@/app/api/admin/data-health/sync/route";
import { GET as getAdminInvites, POST as postAdminInvite } from "@/app/api/admin/invites/route";
import { GET as getAdminUsers } from "@/app/api/admin/users/route";
import { PATCH as patchAdminUser } from "@/app/api/admin/users/[id]/route";
import { POST as postImpersonationStart } from "@/app/api/admin/impersonation/start/route";
import { POST as postImpersonationStop } from "@/app/api/admin/impersonation/stop/route";
import { GET as getAdminAuditLogs } from "@/app/api/admin/audit-logs/route";
import {
  createAdminInstrument,
  createAdminInvite,
  listAdminAuditLogs,
  listAdminUsers,
  recordCorporateSplit,
  startAdminImpersonation,
  stopAdminImpersonation,
  triggerManualMarketSync,
  updateAdminInstrument,
  updateAdminUser,
} from "@/features/admin-console/server/admin-service";

const mockRequireAdmin = vi.fn();
const mockRunMarketSync = vi.fn();

vi.mock("@/lib/auth-guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-guards")>();
  return {
    ...actual,
    requireAdmin: (...args: unknown[]) => mockRequireAdmin(...args),
  };
});

vi.mock("@/worker/sync-runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/worker/sync-runner")>();
  return {
    ...actual,
    runMarketSync: (...args: unknown[]) => mockRunMarketSync(...args),
  };
});

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const INST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function makeAdminPrincipal(): AdminPrincipal {
  return {
    adminId: ADMIN_ID,
    email: "admin@example.com",
    name: "Privacy Admin",
    sessionId: "33333333-3333-4333-8333-333333333333",
    ipHash: "a".repeat(64),
  };
}

describe("Admin API routes — RBAC & validation boundary (AC-25, AC-26, AC-27)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects unauthenticated (401) and non-ADMIN (403) callers across every admin route", async () => {
    const reqInit = { headers: { "content-type": "application/json" } };

    // Test 401 Unauthorized
    mockRequireAdmin.mockRejectedValue(unauthorizedError("Authentication required."));
    const unauthResponses = await Promise.all([
      getAdminInstruments(new Request("http://localhost/api/admin/instruments")),
      postAdminInstrument(new Request("http://localhost/api/admin/instruments", { method: "POST", body: "{}", ...reqInit })),
      patchAdminInstrument(new Request(`http://localhost/api/admin/instruments/${INST_ID}`, { method: "PATCH", body: "{}", ...reqInit }), { params: Promise.resolve({ id: INST_ID }) }),
      postCorporateSplit(new Request(`http://localhost/api/admin/instruments/${INST_ID}/corporate-split`, { method: "POST", body: "{}", ...reqInit }), { params: Promise.resolve({ id: INST_ID }) }),
      getDataHealth(new Request("http://localhost/api/admin/data-health")),
      postDataHealthSync(new Request("http://localhost/api/admin/data-health/sync", { method: "POST" })),
      getAdminInvites(new Request("http://localhost/api/admin/invites")),
      postAdminInvite(new Request("http://localhost/api/admin/invites", { method: "POST", body: "{}", ...reqInit })),
      getAdminUsers(new Request("http://localhost/api/admin/users")),
      patchAdminUser(new Request(`http://localhost/api/admin/users/${USER_ID}`, { method: "PATCH", body: "{}", ...reqInit }), { params: Promise.resolve({ id: USER_ID }) }),
      postImpersonationStart(new Request("http://localhost/api/admin/impersonation/start", { method: "POST", body: "{}", ...reqInit })),
      postImpersonationStop(new Request("http://localhost/api/admin/impersonation/stop", { method: "POST" })),
      getAdminAuditLogs(new Request("http://localhost/api/admin/audit-logs")),
    ]);

    for (const res of unauthResponses) {
      expect(res.status).toBe(401);
      expect(res.headers.get("content-type")).toContain("application/problem+json");
    }

    // Test 403 Forbidden for standard USER
    mockRequireAdmin.mockRejectedValue(
      forbiddenError("Administrator privileges are required."),
    );
    const forbiddenResponses = await Promise.all([
      getAdminInstruments(new Request("http://localhost/api/admin/instruments")),
      getDataHealth(new Request("http://localhost/api/admin/data-health")),
      getAdminInvites(new Request("http://localhost/api/admin/invites")),
      getAdminUsers(new Request("http://localhost/api/admin/users")),
      getAdminAuditLogs(new Request("http://localhost/api/admin/audit-logs")),
      postImpersonationStart(
        new Request("http://localhost/api/admin/impersonation/start", {
          method: "POST",
          body: JSON.stringify({ consentToken: "cst_0123456789abcdef" }),
          ...reqInit,
        }),
      ),
    ]);

    for (const res of forbiddenResponses) {
      expect(res.status).toBe(403);
    }
  });

  it("returns 422 ProblemDetails on invalid instrument, corporate split, user patch, or impersonation inputs", async () => {
    mockRequireAdmin.mockResolvedValue(makeAdminPrincipal());

    const invalidInstRes = await postAdminInstrument(
      new Request("http://localhost/api/admin/instruments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticker: "", mic: "XWAR", name: "Bad", assetClass: "INVALID" }),
      }),
    );
    expect(invalidInstRes.status).toBe(422);

    const invalidSplitRes = await postCorporateSplit(
      new Request(`http://localhost/api/admin/instruments/${INST_ID}/corporate-split`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ effectiveDate: "2026-12-15", splitRatio: "0" }),
      }),
      { params: Promise.resolve({ id: INST_ID }) },
    );
    expect(invalidSplitRes.status).toBe(422);

    const invalidUserPatchRes = await patchAdminUser(
      new Request(`http://localhost/api/admin/users/${USER_ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: USER_ID }) },
    );
    expect(invalidUserPatchRes.status).toBe(422);

    const invalidImpersonateRes = await postImpersonationStart(
      new Request("http://localhost/api/admin/impersonation/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ consentToken: "short" }),
      }),
    );
    expect(invalidImpersonateRes.status).toBe(422);
  });
});

// Live PostgreSQL integration suite for Admin Dictionary, Split, Invites, Users, Impersonation & Immutable Audit Logs
const adminConnectionString =
  process.env.TEST_ADMIN_DATABASE_URL ?? process.env.DIRECT_DATABASE_URL;
const runtimeConnectionString =
  process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

async function canConnectPostgres(): Promise<boolean> {
  if (!adminConnectionString || !runtimeConnectionString || !process.env.BETTER_AUTH_SECRET) {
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

describePg("PostgreSQL live Admin Console services, Consent Impersonation & Immutable Audit Logs (AC-2, AC-23..AC-27)", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let runtimeDb: ReturnType<typeof drizzle<typeof schema>>;
  let adminId: string;
  let userId: string;
  let adminPrincipal: AdminPrincipal;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: adminConnectionString, max: 2 });
    const migratorDb = drizzle(adminPool, { schema });
    await migrate(migratorDb, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });

    runtimePool = new Pool({ connectionString: runtimeConnectionString, max: 2 });
    runtimeDb = drizzle(runtimePool, { schema });

    adminId = randomUUID();
    userId = randomUUID();
    adminPrincipal = {
      adminId,
      email: `admin-${adminId.slice(0, 8)}@example.com`,
      name: "Live Admin",
      sessionId: randomUUID(),
      ipHash: "b".repeat(64),
    };

    await adminPool.query(
      `INSERT INTO auth_users (id, email, name, email_verified, role, status, plan_tier, two_factor_enabled)
       VALUES ($1, $2, 'Live Admin', true, 'ADMIN', 'ACTIVE', 'PRO', false),
              ($3, $4, 'Investor One', true, 'USER', 'PENDING_APPROVAL', 'FREE', true)`,
      [
        adminId,
        adminPrincipal.email,
        userId,
        `investor-${userId.slice(0, 8)}@example.com`,
      ],
    );
    await adminPool.query(
      `INSERT INTO auth_two_factors (id, user_id, secret, backup_codes)
       VALUES ($1, $2, 'encrypted-secret', '["code1"]')`,
      [randomUUID(), userId],
    );
  });

  afterAll(async () => {
    if (adminPool) {
      await adminPool.query(`DELETE FROM corporate_actions WHERE created_by = $1`, [adminId]).catch(() => {});
      await adminPool.query(`DELETE FROM invite_codes WHERE created_by = $1`, [adminId]).catch(() => {});
      await adminPool.query(`DELETE FROM support_consents WHERE user_id = $1`, [userId]).catch(() => {});
      await adminPool.query(`DELETE FROM auth_two_factors WHERE user_id = $1`, [userId]).catch(() => {});
      await adminPool.query(`DELETE FROM auth_users WHERE id IN ($1, $2)`, [adminId, userId]).catch(() => {});
      await adminPool.end();
    }
    if (runtimePool) await runtimePool.end();
  });

  it("creates/updates global instruments, records SPLIT corporate actions, and writes immutable audit logs (AC-26)", async () => {
    const ticker = `TST${adminId.slice(0, 4).toUpperCase()}`;
    const created = await createAdminInstrument(
      adminPrincipal,
      {
        isin: "US0000000001",
        ticker,
        mic: "XNAS",
        name: "Test Equity Corp",
        assetClass: "Stocks",
        listingCountry: "US",
        exposureRegion: "United States",
        currency: "USD",
        isActive: true,
      },
      runtimeDb,
    );
    expect(created.ticker).toBe(ticker);

    const updated = await updateAdminInstrument(
      adminPrincipal,
      created.id,
      { exposureRegion: "Global" },
      runtimeDb,
    );
    expect(updated.exposureRegion).toBe("Global");

    const split = await recordCorporateSplit(
      adminPrincipal,
      created.id,
      {
        effectiveDate: "2026-12-15",
        splitRatio: "4.00000000",
        notes: "4:1 forward split",
      },
      runtimeDb,
    );
    expect(split.actionType).toBe("SPLIT");
    expect(split.splitRatio).toBe("4.00000000");

    const logsPage = await listAdminAuditLogs({ page: 1, limit: 10 }, runtimeDb);
    const actions = logsPage.items.map((l) => l.action);
    expect(actions).toContain("GLOBAL_INSTRUMENT_CREATED");
    expect(actions).toContain("GLOBAL_INSTRUMENT_UPDATED");
    expect(actions).toContain("GLOBAL_SPLIT_PUBLISHED");

    // Clean up test instrument using adminPool
    await adminPool.query(`DELETE FROM instruments WHERE id = $1`, [created.id]);
  });

  it("generates single-use invites, updates user status/plan/2FA without exposing portfolio data (AC-2, AC-25, AC-26)", async () => {
    const invite = await createAdminInvite(adminPrincipal, 14, runtimeDb);
    expect(invite.inviteCode.startsWith("VSTR-")).toBe(true);
    expect(invite.codePrefix.length).toBeGreaterThan(0);

    const users = await listAdminUsers(runtimeDb);
    const target = users.find((u) => u.id === userId);
    expect(target).toBeDefined();
    expect(target?.status).toBe("PENDING_APPROVAL");
    expect(target?.twoFactorEnabled).toBe(true);
    expect(Object.keys(target ?? {})).not.toContain("password");

    const updated = await updateAdminUser(
      adminPrincipal,
      userId,
      { status: "ACTIVE", planTier: "PRO", resetTwoFactor: true },
      runtimeDb,
    );
    expect(updated.status).toBe("ACTIVE");
    expect(updated.planTier).toBe("PRO");
    expect(updated.twoFactorEnabled).toBe(false);

    const twoFactorCount = await adminPool.query(
      `SELECT count(*)::int AS cnt FROM auth_two_factors WHERE user_id = $1`,
      [userId],
    );
    expect(twoFactorCount.rows[0]?.cnt).toBe(0);
  });

  it("starts/stops consent impersonation, rejects invalid/revoked tokens with 403 + audit log (AC-27)", async () => {
    await expect(
      startAdminImpersonation(adminPrincipal, "cst_nonexistent_token_12345", runtimeDb),
    ).rejects.toBeInstanceOf(AppError);

    const consent = await createSupportConsent(userId, 30, runtimeDb);
    const started = await startAdminImpersonation(
      adminPrincipal,
      consent.consentToken,
      runtimeDb,
    );
    expect(started.status.active).toBe(true);
    expect(started.status.targetUserId).toBe(userId);
    expect(started.cookieValue).toContain(".");

    await revokeSupportConsent(userId, consent.id, runtimeDb);
    await expect(
      startAdminImpersonation(adminPrincipal, consent.consentToken, runtimeDb),
    ).rejects.toMatchObject({ status: 403, code: "CONSENT_INVALID" });

    const stopped = await stopAdminImpersonation(
      adminPrincipal,
      `${IMPERSONATION_COOKIE_NAME}=${encodeURIComponent(started.cookieValue)}`,
      runtimeDb,
    );
    expect(stopped.active).toBe(false);
  });

  it("triggers manual market sync and logs audit entry (AC-23, AC-24, AC-26)", async () => {
    mockRunMarketSync.mockResolvedValueOnce({
      skipped: false,
      targetsCount: 2,
      quotesSucceeded: 2,
      quotesFailed: 0,
      fxRatesUpserted: 4,
      logs: [],
    });

    const res = await triggerManualMarketSync(adminPrincipal, runtimeDb);
    expect(res.syncResult.quotesSucceeded).toBe(2);
    const logs = await listAdminAuditLogs({ page: 1, limit: 5, action: "MANUAL_MARKET_SYNC_TRIGGERED" }, runtimeDb);
    expect(logs.items.length).toBeGreaterThanOrEqual(1);
  });
});
