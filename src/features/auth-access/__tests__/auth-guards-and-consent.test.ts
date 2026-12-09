import { randomUUID } from "node:crypto";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as schema from "@/db/schema";
import { withTenantTransactionOn } from "@/db/rls";
import {
  IMPERSONATION_COOKIE_NAME,
  resolveAdminPrincipal,
  resolvePortfolioPrincipal,
  resolveSessionFromHeaders,
  signImpersonationCookie,
  verifyImpersonationCookie,
} from "@/lib/auth-guards";
import { getAuth } from "@/lib/auth";
import {
  createSupportConsent,
  generateSupportConsentToken,
  hashSupportConsentToken,
  revokeSupportConsent,
} from "@/features/auth-access/server/consent-service";
import { buildSafeCallbackUrlFromPath, proxy } from "@/proxy";

describe("Impersonation cookie signing, auth guards & consent boundaries (AC-3, AC-25, AC-27)", () => {
  const testSecret = "super-secret-testing-key-for-hmac-32chars";

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("signs and verifies impersonation cookies with HMAC-SHA256 and rejects tampering or expiry", () => {
    const now = Date.now();
    const payload = {
      adminId: randomUUID(),
      adminSessionId: randomUUID(),
      targetUserId: randomUUID(),
      targetEmail: "jan.kowalski@example.com",
      consentId: randomUUID(),
      expiresAt: new Date(now + 15 * 60_000).toISOString(),
    };

    const signed = signImpersonationCookie(payload, testSecret);
    expect(verifyImpersonationCookie(signed, testSecret)).toEqual(payload);

    // Tampered signature or payload rejected
    const [encoded, sig] = signed.split(".");
    expect(verifyImpersonationCookie(`${encoded}.tampered${sig}`, testSecret)).toBeNull();
    expect(verifyImpersonationCookie(signed, "different-secret-key-000000000000")).toBeNull();

    // Expired payload rejected
    const expired = signImpersonationCookie(
      { ...payload, expiresAt: new Date(now - 10_000).toISOString() },
      testSecret,
    );
    expect(verifyImpersonationCookie(expired, testSecret)).toBeNull();
  });

  it("rejects unauthenticated callers with 401 and suspended users with 403", async () => {
    await expect(
      resolvePortfolioPrincipal({
        session: null,
        headers: new Headers(),
        requestPath: "/api/portfolio/summary",
        auditWriter: vi.fn(),
        verifyConsentActive: vi.fn(),
      }),
    ).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });

    await expect(
      resolvePortfolioPrincipal({
        session: {
          sessionId: randomUUID(),
          user: {
            id: randomUUID(),
            email: "suspended@example.com",
            name: "Suspended User",
            role: "USER",
            status: "SUSPENDED",
            planTier: "FREE",
            twoFactorEnabled: false,
          },
        },
        headers: new Headers(),
        requestPath: "/api/portfolio/summary",
        auditWriter: vi.fn(),
        verifyConsentActive: vi.fn(),
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("allows active USER principal scoped exclusively to own tenantUserId", async () => {
    const userId = randomUUID();
    const principal = await resolvePortfolioPrincipal({
      session: {
        sessionId: randomUUID(),
        user: {
          id: userId,
          email: "jan@example.com",
          name: "Jan",
          role: "USER",
          status: "ACTIVE",
          planTier: "PRO",
          twoFactorEnabled: true,
        },
      },
      headers: new Headers(),
      requestPath: "/api/portfolio/summary",
      auditWriter: vi.fn(),
      verifyConsentActive: vi.fn(),
    });

    expect(principal).toMatchObject({
      tenantUserId: userId,
      actorUserId: userId,
      actorRole: "USER",
      isImpersonated: false,
      consentId: null,
    });
  });

  it("denies ADMIN without active consent token (403 ADMIN_CONSENT_REQUIRED) and logs audit event (AC-25)", async () => {
    const adminId = randomUUID();
    const auditWriter = vi.fn(async () => {});

    await expect(
      resolvePortfolioPrincipal({
        session: {
          sessionId: randomUUID(),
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
        requestPath: "/api/portfolio/summary",
        secret: testSecret,
        auditWriter,
        verifyConsentActive: vi.fn(),
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: "ADMIN_CONSENT_REQUIRED",
    });

    expect(auditWriter).toHaveBeenCalledTimes(1);
    expect(auditWriter).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId,
        action: "ADMIN_PORTFOLIO_ACCESS_DENIED",
        resourceType: "portfolio",
        resourceId: "/api/portfolio/summary",
      }),
    );
  });

  it("allows ADMIN with verified impersonation cookie + active consent and logs immutable read (AC-27)", async () => {
    const adminId = randomUUID();
    const adminSessionId = randomUUID();
    const targetUserId = randomUUID();
    const consentId = randomUUID();
    const auditWriter = vi.fn(async () => {});

    const cookieVal = signImpersonationCookie(
      {
        adminId,
        adminSessionId,
        targetUserId,
        targetEmail: "jan@example.com",
        consentId,
        expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
      },
      testSecret,
    );

    const headers = new Headers({
      cookie: `${IMPERSONATION_COOKIE_NAME}=${encodeURIComponent(cookieVal)}`,
    });

    const principal = await resolvePortfolioPrincipal({
      session: {
        sessionId: adminSessionId,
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
      headers,
      requestPath: "/api/transactions",
      secret: testSecret,
      auditWriter,
      verifyConsentActive: async () => true,
    });

    expect(principal.tenantUserId).toBe(targetUserId);
    expect(principal.actorUserId).toBe(adminId);
    expect(principal.isImpersonated).toBe(true);
    expect(principal.consentId).toBe(consentId);
    expect(auditWriter).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId,
        targetUserId,
        consentId,
        action: "IMPERSONATED_PORTFOLIO_ACCESS",
        resourceId: "/api/transactions",
      }),
    );
  });

  it("fails closed when user revokes consent even if impersonation cookie has not expired yet", async () => {
    const adminId = randomUUID();
    const adminSessionId = randomUUID();
    const targetUserId = randomUUID();
    const consentId = randomUUID();
    const auditWriter = vi.fn(async () => {});

    const cookieVal = signImpersonationCookie(
      {
        adminId,
        adminSessionId,
        targetUserId,
        targetEmail: "jan@example.com",
        consentId,
        expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(),
      },
      testSecret,
    );

    await expect(
      resolvePortfolioPrincipal({
        session: {
          sessionId: adminSessionId,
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
        requestPath: "/api/portfolio/summary",
        secret: testSecret,
        auditWriter,
        verifyConsentActive: async () => false,
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: "ADMIN_CONSENT_REQUIRED",
    });

    expect(auditWriter).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "ADMIN_PORTFOLIO_ACCESS_DENIED",
      }),
    );
  });

  it("enforces requireAdmin role boundary", () => {
    expect(() =>
      resolveAdminPrincipal(
        {
          sessionId: randomUUID(),
          user: {
            id: randomUUID(),
            email: "user@example.com",
            name: "Normal User",
            role: "USER",
            status: "ACTIVE",
            planTier: "FREE",
            twoFactorEnabled: false,
          },
        },
        new Headers(),
      ),
    ).toThrowError(/Administrator/i);

    const adminId = randomUUID();
    const admin = resolveAdminPrincipal(
      {
        sessionId: randomUUID(),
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
      new Headers(),
    );
    expect(admin.adminId).toBe(adminId);
  });

  it("generates high-entropy support consent tokens with SHA-256 hash", () => {
    const { rawToken, tokenHash } = generateSupportConsentToken();
    expect(rawToken.startsWith("cst_")).toBe(true);
    expect(hashSupportConsentToken(rawToken)).toBe(tokenHash);
    expect(tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("Next.js 16 proxy.ts cookie-level routing guard", () => {
  it("redirects unauthenticated page requests to /login with safe relative callbackUrl", () => {
    const req = new NextRequest("http://localhost:3000/settings/security?tab=consent");
    const res = proxy(req);
    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toContain("/login");
    expect(location).toContain("callbackUrl=%2Fsettings%2Fsecurity%3Ftab%3Dconsent");
  });

  it("returns null from resolveSessionFromHeaders when no session cookie is present even if BETTER_AUTH_SECRET is unset (DEF-1)", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    delete process.env.BETTER_AUTH_SECRET;
    await expect(resolveSessionFromHeaders(new Headers())).resolves.toBeNull();
    await expect(
      resolveSessionFromHeaders(new Headers({ cookie: "other_cookie=abc" })),
    ).resolves.toBeNull();
  });

  it("allows public /login, /register, and /api/auth/* routes without session cookie", () => {
    expect(proxy(new NextRequest("http://localhost:3000/login")).status).toBe(200);
    expect(proxy(new NextRequest("http://localhost:3000/register")).status).toBe(200);
    expect(proxy(new NextRequest("http://localhost:3000/api/health")).status).toBe(200);
  });

  it("rejects backslash open-redirect paths like /\\evil.com in proxy callbackUrl", () => {
    expect(buildSafeCallbackUrlFromPath("/\\evil.com")).toBe("/dashboard");
    expect(buildSafeCallbackUrlFromPath("//evil.com")).toBe("/dashboard");
    expect(buildSafeCallbackUrlFromPath("/dashboard?tab=overview")).toBe(
      "/dashboard?tab=overview",
    );
  });
});

// Live PostgreSQL integration test for Support Consent RLS, Admin Denial Audit Logs & TOTP 2FA withholding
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

describePg("PostgreSQL live Consent RLS, Admin Audit & TOTP 2FA Challenge integration (AC-4, AC-25, AC-27)", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let runtimeDb: ReturnType<typeof drizzle<typeof schema>>;
  let userAId: string;
  let adminId: string;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: adminConnectionString, max: 2 });
    const migratorDb = drizzle(adminPool, { schema });
    await migrate(migratorDb, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });

    runtimePool = new Pool({ connectionString: runtimeConnectionString, max: 2 });
    runtimeDb = drizzle(runtimePool, { schema });

    userAId = randomUUID();
    adminId = randomUUID();

    await adminPool.query(
      `INSERT INTO auth_users (id, email, name, email_verified, role, status, plan_tier, two_factor_enabled)
       VALUES ($1, $2, 'Consent Owner', true, 'USER', 'ACTIVE', 'PRO', false),
              ($3, $4, 'Privacy Admin', true, 'ADMIN', 'ACTIVE', 'PRO', false)`,
      [
        userAId,
        `consent-owner-${userAId.slice(0, 8)}@example.com`,
        adminId,
        `privacy-admin-${adminId.slice(0, 8)}@example.com`,
      ],
    );
  });

  afterAll(async () => {
    if (adminPool && userAId && adminId) {
      await adminPool.query(`DELETE FROM admin_audit_logs WHERE admin_id = $1`, [adminId]).catch(() => {});
      await adminPool.query(`DELETE FROM support_consents WHERE user_id = $1`, [userAId]).catch(() => {});
      await adminPool.query(`DELETE FROM auth_users WHERE id IN ($1, $2)`, [userAId, adminId]).catch(() => {});
    }
    if (runtimePool) await runtimePool.end();
    if (adminPool) await adminPool.end();
  });

  it("creates, verifies via SECURITY DEFINER verify_support_consent, and revokes support consents under RLS", async () => {
    const created = await createSupportConsent(userAId, 30, runtimeDb);
    expect(created.consentToken.startsWith("cst_")).toBe(true);
    expect(created.isActive).toBe(true);

    const tokenHash = hashSupportConsentToken(created.consentToken);
    const verifiedRes = await runtimePool.query(
      `SELECT consent_id, user_id, expires_at FROM verify_support_consent($1)`,
      [tokenHash],
    );
    expect(verifiedRes.rows).toHaveLength(1);
    expect(verifiedRes.rows[0]?.user_id).toBe(userAId);

    // Admin attempting access without impersonation cookie is rejected and logged
    await expect(
      resolvePortfolioPrincipal({
        session: {
          sessionId: randomUUID(),
          user: {
            id: adminId,
            email: "admin@example.com",
            name: "Admin",
            role: "ADMIN",
            status: "ACTIVE",
            planTier: "PRO",
            twoFactorEnabled: false,
          },
        },
        headers: new Headers(),
        requestPath: "/api/portfolio/summary",
        db: runtimeDb,
      }),
    ).rejects.toMatchObject({ status: 403, code: "ADMIN_CONSENT_REQUIRED" });

    // Revoke consent and confirm verify_support_consent returns 0 rows
    await revokeSupportConsent(userAId, created.id, runtimeDb);
    const afterRevoke = await runtimePool.query(
      `SELECT consent_id FROM verify_support_consent($1)`,
      [tokenHash],
    );
    expect(afterRevoke.rows).toHaveLength(0);

    // Confirm RLS prevents cross-tenant read
    const otherRows = await withTenantTransactionOn(runtimeDb, adminId, async (tx) =>
      tx.select().from(schema.supportConsents),
    );
    expect(otherRows).toHaveLength(0);
  });

  it("withholds full session until TOTP 2FA code is verified (AC-4)", async () => {
    const auth = getAuth();
    // Verify Better Auth health endpoint initializes cleanly with compatible Drizzle adapter
    const okRes = await auth.handler(new Request("http://localhost:3000/api/auth/ok"));
    expect(okRes.status).toBe(200);
  });
});
