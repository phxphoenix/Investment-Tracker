import {
  hash as argon2Hash,
  verify as argon2Verify,
  type Options as Argon2Options,
} from "@node-rs/argon2";
import { APIError, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins/two-factor";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  authAccounts,
  authSessions,
  authTwoFactors,
  authUsers,
  authVerifications,
} from "@/db/schema";
import { getServerEnv, requireEnvVar } from "@/lib/env";
import { getFeatureFlags } from "@/lib/feature-flags";
import { getClaimedInviteContext } from "@/features/auth-access/server/invite-context";

type DrizzleAdapterFactory = ReturnType<typeof drizzleAdapter>;
type BetterAuthCoreOptions = Parameters<DrizzleAdapterFactory>[0];
type BetterAuthDBAdapter = ReturnType<DrizzleAdapterFactory>;

// Argon2id (2) + Version 0x13 (1) numeric constants avoid isolatedModules const-enum errors
const ARGON2ID_OPTIONS: Argon2Options = {
  algorithm: 2,
  version: 1,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

export async function hashPasswordArgon2id(password: string): Promise<string> {
  return argon2Hash(password, ARGON2ID_OPTIONS);
}

export async function verifyPasswordArgon2id({
  hash,
  password,
}: {
  hash: string;
  password: string;
}): Promise<boolean> {
  if (!hash || !hash.startsWith("$argon2")) {
    return false;
  }
  try {
    return await argon2Verify(hash, password);
  } catch {
    return false;
  }
}

const VIRTUAL_TWO_FACTOR_FIELDS = new Set([
  "verified",
  "failedVerificationCount",
  "lockedUntil",
]);

function stripVirtualTwoFactorFields(
  values: Record<string, unknown>,
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(values)) {
    if (!VIRTUAL_TWO_FACTOR_FIELDS.has(key)) {
      cleaned[key] = val;
    }
  }
  return cleaned;
}

function isTwoFactorModel(model: string): boolean {
  return model === "twoFactor" || model === "auth_two_factors";
}

/**
 * Adapts Better Auth 1.7's twoFactor plugin fields (`verified`, `failedVerificationCount`, `lockedUntil`)
 * onto the immutable S1 `auth_two_factors` table (`id`, `userId`, `secret`, `backupCodes`)
 * by deriving `verified` from `auth_users.twoFactorEnabled`.
 */
function createCompatibleDrizzleAdapter(): DrizzleAdapterFactory {
  const db = getDb();
  const baseFactory = drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: authUsers,
      session: authSessions,
      account: authAccounts,
      verification: authVerifications,
      twoFactor: authTwoFactors,
    },
  });

  return (options: BetterAuthCoreOptions): BetterAuthDBAdapter => {
    const inner = baseFactory(options);

    const attachVerified = async (
      row: Record<string, unknown> | null,
    ): Promise<Record<string, unknown> | null> => {
      if (!row || typeof row !== "object") {
        return row;
      }
      if ("verified" in row) {
        return row;
      }
      const userId = typeof row.userId === "string" ? row.userId : null;
      let isVerified = true;
      if (userId) {
        const [u] = await db
          .select({ twoFactorEnabled: authUsers.twoFactorEnabled })
          .from(authUsers)
          .where(eq(authUsers.id, userId))
          .limit(1);
        isVerified = Boolean(u?.twoFactorEnabled);
      }
      return {
        ...row,
        verified: isVerified,
      };
    };

    const create: BetterAuthDBAdapter["create"] = async <
      T extends Record<string, unknown>,
      R = T,
    >(
      args: Parameters<BetterAuthDBAdapter["create"]>[0],
    ): Promise<R> => {
      if (!isTwoFactorModel(args.model)) {
        return inner.create<T, R>(args as Parameters<BetterAuthDBAdapter["create"]>[0] & { data: Omit<T, "id"> });
      }
      const rawData = args.data as Record<string, unknown>;
      const cleaned = stripVirtualTwoFactorFields(rawData);
      const created = await inner.create<Record<string, unknown>>({
        ...args,
        data: cleaned,
      });
      if (created && typeof created === "object") {
        return {
          ...created,
          verified: Boolean(rawData.verified),
        } as unknown as R;
      }
      return created as unknown as R;
    };

    const findOne: BetterAuthDBAdapter["findOne"] = async <T>(
      args: Parameters<BetterAuthDBAdapter["findOne"]>[0],
    ): Promise<T | null> => {
      const row = await inner.findOne<Record<string, unknown>>(args);
      if (!isTwoFactorModel(args.model)) {
        return row as T | null;
      }
      return (await attachVerified(row)) as T | null;
    };

    const findMany: BetterAuthDBAdapter["findMany"] = async <T>(
      args: Parameters<BetterAuthDBAdapter["findMany"]>[0],
    ): Promise<T[]> => {
      const rows = await inner.findMany<Record<string, unknown>>(args);
      if (!isTwoFactorModel(args.model)) {
        return rows as T[];
      }
      const enriched = await Promise.all(rows.map((r) => attachVerified(r)));
      return enriched as T[];
    };

    const update: BetterAuthDBAdapter["update"] = async <T>(
      args: Parameters<BetterAuthDBAdapter["update"]>[0],
    ): Promise<T | null> => {
      if (!isTwoFactorModel(args.model)) {
        return inner.update<T>(args);
      }
      const rawUpdate = args.update as Record<string, unknown>;
      const cleaned = stripVirtualTwoFactorFields(rawUpdate);
      if (Object.keys(cleaned).length === 0) {
        const existing = await inner.findOne<Record<string, unknown>>({
          model: args.model,
          where: args.where,
        });
        if (existing) {
          return {
            ...existing,
            ...("verified" in rawUpdate ? { verified: Boolean(rawUpdate.verified) } : {}),
          } as T;
        }
        return null;
      }
      const updated = await inner.update<Record<string, unknown>>({
        ...args,
        update: cleaned,
      });
      return (await attachVerified(updated)) as T | null;
    };

    return {
      ...inner,
      create,
      findOne,
      findMany,
      update,
    };
  };
}

function createAuthInstance() {
  const env = getServerEnv();
  const flags = getFeatureFlags();
  const isProd = env.NODE_ENV === "production";
  const secret = requireEnvVar("BETTER_AUTH_SECRET");

  return betterAuth({
    appName: "Vestra Ledger",
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret,
    database: createCompatibleDrizzleAdapter(),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      autoSignIn: true,
      password: {
        hash: hashPasswordArgon2id,
        verify: verifyPasswordArgon2id,
      },
    },
    socialProviders:
      flags.googleOAuth && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            },
          }
        : undefined,
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "USER",
          input: false,
        },
        status: {
          type: "string",
          required: false,
          defaultValue: "ACTIVE",
          input: false,
        },
        planTier: {
          type: "string",
          required: false,
          defaultValue: "FREE",
          input: false,
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: {
        enabled: true,
        maxAge: 5 * 60,
      },
    },
    rateLimit: {
      enabled: env.NODE_ENV !== "test",
      window: 60,
      max: 30,
      storage: "memory",
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/two-factor/*": { window: 60, max: 5 },
      },
    },
    advanced: {
      database: {
        generateId: "uuid",
        validateSchema: false,
      },
      useSecureCookies: isProd,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure: isProd,
        path: "/",
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async () => {
            const currentFlags = getFeatureFlags();
            if (!currentFlags.inviteOnlyMode) {
              return;
            }
            const inviteCtx = getClaimedInviteContext();
            if (!inviteCtx?.inviteId) {
              throw APIError.from("FORBIDDEN", {
                code: "INVITE_REQUIRED",
                message:
                  "Invite-only registration mode is enabled. A valid invite code is required.",
              });
            }
          },
        },
      },
      session: {
        create: {
          before: async (sessionData) => {
            const db = getDb();
            const [u] = await db
              .select({ status: authUsers.status })
              .from(authUsers)
              .where(eq(authUsers.id, sessionData.userId))
              .limit(1);
            if (u && u.status !== "ACTIVE") {
              throw APIError.from("FORBIDDEN", {
                code: "ACCOUNT_NOT_ACTIVE",
                message: "Your account is suspended or pending approval.",
              });
            }
          },
        },
      },
    },
    plugins: [
      twoFactor({
        issuer: "Vestra Ledger",
        accountLockout: {
          enabled: false,
        },
      }),
      nextCookies(),
    ],
  });
}

export type AppAuth = ReturnType<typeof createAuthInstance>;

const globalForAuth = globalThis as unknown as {
  betterAuthInstance?: AppAuth;
};

export function getAuth(): AppAuth {
  if (globalForAuth.betterAuthInstance) {
    return globalForAuth.betterAuthInstance;
  }
  const instance = createAuthInstance();
  if (process.env.NODE_ENV !== "production") {
    globalForAuth.betterAuthInstance = instance;
  }
  return instance;
}

export function resetAuthInstanceForTests(): void {
  globalForAuth.betterAuthInstance = undefined;
}
