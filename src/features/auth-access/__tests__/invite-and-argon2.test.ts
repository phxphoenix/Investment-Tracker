import { randomUUID } from "node:crypto";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { AppError } from "@/lib/errors";
import { hashPasswordArgon2id, verifyPasswordArgon2id, getAuth } from "@/lib/auth";
import {
  hashInviteCode,
  registerWithInviteGate,
} from "@/features/auth-access/server/invite-service";

describe("Argon2id password hashing & invite-code hashing (AC-1)", () => {
  it("hashes passwords with Argon2id PHC format and verifies accurately", async () => {
    const hash = await hashPasswordArgon2id("StrongPassphrase#2026");
    expect(hash.startsWith("$argon2id$")).toBe(true);

    expect(
      await verifyPasswordArgon2id({ hash, password: "StrongPassphrase#2026" }),
    ).toBe(true);
    expect(
      await verifyPasswordArgon2id({ hash, password: "WrongPassphrase#2026" }),
    ).toBe(false);
    expect(
      await verifyPasswordArgon2id({ hash: "corrupted-hash", password: "any" }),
    ).toBe(false);
  });

  it("produces deterministic SHA-256 hashes for trimmed invite codes", () => {
    const h1 = hashInviteCode("INV-2026-84K2");
    const h2 = hashInviteCode("  INV-2026-84K2  ");
    const h3 = hashInviteCode("INV-2026-DIFF");
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });
});

describe("Invite-only registration gate service boundaries (AC-1, AC-2)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects missing invite code with 403 INVITE_REQUIRED when invite-only mode is enabled", async () => {
    vi.stubEnv("FF_INVITE_ONLY_MODE", "true");
    const claimInvite = vi.fn();
    const signUp = vi.fn();

    await expect(
      registerWithInviteGate(
        {
          email: "ewa@example.com",
          password: "ValidPassword#123",
          name: "Ewa Nowak",
        },
        new Headers(),
        {
          claimInvite,
          markInviteUsed: vi.fn(),
          releaseInvite: vi.fn(),
          signUpEmail: signUp,
        },
      ),
    ).rejects.toMatchObject({
      status: 403,
      code: "INVITE_REQUIRED",
    });

    expect(claimInvite).not.toHaveBeenCalled();
    expect(signUp).not.toHaveBeenCalled();
  });

  it("rejects used or expired invite code with 403 INVITE_INVALID without calling signUp", async () => {
    vi.stubEnv("FF_INVITE_ONLY_MODE", "true");
    const signUp = vi.fn();

    await expect(
      registerWithInviteGate(
        {
          email: "ewa@example.com",
          password: "ValidPassword#123",
          name: "Ewa Nowak",
          inviteCode: "EXPIRED-000",
        },
        new Headers(),
        {
          claimInvite: async () => null,
          markInviteUsed: vi.fn(),
          releaseInvite: vi.fn(),
          signUpEmail: signUp,
        },
      ),
    ).rejects.toMatchObject({
      status: 403,
      code: "INVITE_INVALID",
    });

    expect(signUp).not.toHaveBeenCalled();
  });

  it("releases claimed invite code if Better Auth signup fails (e.g. duplicate email)", async () => {
    vi.stubEnv("FF_INVITE_ONLY_MODE", "true");
    const releaseInvite = vi.fn(async () => {});
    const markInviteUsed = vi.fn(async () => {});

    await expect(
      registerWithInviteGate(
        {
          email: "existing@example.com",
          password: "ValidPassword#123",
          name: "Existing User",
          inviteCode: "INV-VALID-01",
        },
        new Headers(),
        {
          claimInvite: async () => ({ id: "inv-123" }),
          markInviteUsed,
          releaseInvite,
          signUpEmail: async () => {
            throw new AppError({
              code: "CONFLICT",
              status: 409,
              title: "Conflict",
              detail: "User already exists.",
            });
          },
        },
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
    });

    expect(releaseInvite).toHaveBeenCalledWith("inv-123");
    expect(markInviteUsed).not.toHaveBeenCalled();
  });

  it("allows registration without invite code when FF_INVITE_ONLY_MODE=false", async () => {
    vi.stubEnv("FF_INVITE_ONLY_MODE", "false");
    const claimInvite = vi.fn();

    const result = await registerWithInviteGate(
      {
        email: "open@example.com",
        password: "ValidPassword#123",
        name: "Open User",
      },
      new Headers(),
      {
        claimInvite,
        markInviteUsed: vi.fn(),
        releaseInvite: vi.fn(),
        signUpEmail: async () => ({
          user: {
            id: randomUUID(),
            email: "open@example.com",
            name: "Open User",
            role: "USER",
            status: "ACTIVE",
            planTier: "FREE",
            twoFactorEnabled: false,
          },
          responseHeaders: new Headers({ "set-cookie": "better-auth.session_token=abc; HttpOnly; SameSite=Lax" }),
        }),
      },
    );

    expect(claimInvite).not.toHaveBeenCalled();
    expect(result.user.email).toBe("open@example.com");
    expect(result.responseHeaders.get("set-cookie")).toContain("HttpOnly");
  });
});

// Live PostgreSQL integration suite verifying atomic concurrency & Better Auth hooks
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

describePg("PostgreSQL live Better Auth + Atomic Invite Gate integration (AC-1, AC-2)", () => {
  let adminPool: Pool;
  let adminUserId: string;
  const createdEmails: string[] = [];

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: adminConnectionString, max: 2 });
    const migratorDb = drizzle(adminPool, { schema });
    await migrate(migratorDb, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });

    adminUserId = randomUUID();
    const adminEmail = `seed-admin-${adminUserId.slice(0, 8)}@example.com`;
    createdEmails.push(adminEmail);
    await adminPool.query(
      `INSERT INTO auth_users (id, email, name, email_verified, role, status, plan_tier, two_factor_enabled)
       VALUES ($1, $2, 'Seed Admin', true, 'ADMIN', 'ACTIVE', 'PRO', false)`,
      [adminUserId, adminEmail],
    );
  });

  afterAll(async () => {
    if (adminPool && createdEmails.length > 0) {
      await adminPool
        .query(`DELETE FROM invite_codes WHERE created_by = $1`, [adminUserId])
        .catch(() => {});
      await adminPool
        .query(`DELETE FROM auth_users WHERE email = ANY($1::text[])`, [createdEmails])
        .catch(() => {});
    }
    if (adminPool) await adminPool.end();
  });

  it("enforces atomic single-use invite redemption under concurrent signups and stores Argon2id hash", async () => {
    const rawCode = `INV-RACE-${randomUUID().slice(0, 8)}`;
    await adminPool.query(
      `INSERT INTO invite_codes (id, code_hash, code_prefix, created_by, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '1 day')`,
      [randomUUID(), hashInviteCode(rawCode), rawCode.slice(0, 8), adminUserId],
    );

    const email1 = `race1-${randomUUID().slice(0, 8)}@example.com`;
    const email2 = `race2-${randomUUID().slice(0, 8)}@example.com`;
    createdEmails.push(email1, email2);

    const [r1, r2] = await Promise.allSettled([
      registerWithInviteGate(
        { email: email1, password: "StrongPassword#2026", name: "Race One", inviteCode: rawCode },
        new Headers(),
      ),
      registerWithInviteGate(
        { email: email2, password: "StrongPassword#2026", name: "Race Two", inviteCode: rawCode },
        new Headers(),
      ),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const winnerId = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof registerWithInviteGate>>>).value.user.id;
    const accountRows = await adminPool.query(
      `SELECT password FROM auth_accounts WHERE user_id = $1 AND provider_id = 'credential'`,
      [winnerId],
    );
    expect(accountRows.rows[0]?.password).toMatch(/^\$argon2id\$/);
  });

  it("blocks direct /api/auth/sign-up/email bypass when invite-only mode is enabled", async () => {
    const bypassEmail = `bypass-${randomUUID().slice(0, 8)}@example.com`;
    createdEmails.push(bypassEmail);

    const auth = getAuth();
    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: bypassEmail,
          password: "StrongPassword#2026",
          name: "Bypass Attempt",
        }),
      }),
    );

    expect(res.status).toBe(403);
    const rows = await adminPool.query(`SELECT id FROM auth_users WHERE email = $1`, [bypassEmail]);
    expect(rows.rowCount).toBe(0);
  });
});
