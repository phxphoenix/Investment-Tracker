import { createHash } from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { RegisterInput, SessionUserDto } from "@/contracts/auth";
import { getDb, type AppDatabase } from "@/db/client";
import { authUsers, inviteCodes } from "@/db/schema";
import {
  AppError,
  conflictError,
  forbiddenError,
  validationError,
} from "@/lib/errors";
import { getFeatureFlags } from "@/lib/feature-flags";
import { getAuth } from "@/lib/auth";
import { runWithClaimedInvite } from "./invite-context";

export interface InviteGateDeps {
  claimInvite: (codeHash: string) => Promise<{ id: string } | null>;
  markInviteUsed: (inviteId: string, userId: string) => Promise<void>;
  releaseInvite: (inviteId: string) => Promise<void>;
  signUpEmail: (
    input: { email: string; password: string; name: string },
    headers: Headers,
  ) => Promise<{ user: SessionUserDto; responseHeaders: Headers }>;
}

export function hashInviteCode(rawCode: string): string {
  return createHash("sha256").update(rawCode.trim()).digest("hex");
}

function createDefaultInviteDeps(db: AppDatabase): InviteGateDeps {
  return {
    async claimInvite(codeHash: string) {
      const [claimed] = await db
        .update(inviteCodes)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(inviteCodes.codeHash, codeHash),
            isNull(inviteCodes.usedAt),
            or(isNull(inviteCodes.expiresAt), gt(inviteCodes.expiresAt, sql`NOW()`)),
          ),
        )
        .returning({ id: inviteCodes.id });
      return claimed ?? null;
    },

    async markInviteUsed(inviteId: string, userId: string) {
      await db
        .update(inviteCodes)
        .set({ usedBy: userId })
        .where(eq(inviteCodes.id, inviteId));
    },

    async releaseInvite(inviteId: string) {
      await db
        .update(inviteCodes)
        .set({ usedAt: null })
        .where(and(eq(inviteCodes.id, inviteId), isNull(inviteCodes.usedBy)));
    },

    async signUpEmail(input, headers) {
      const auth = getAuth();
      const response = await auth.api.signUpEmail({
        body: {
          email: input.email,
          password: input.password,
          name: input.name,
        },
        headers,
        asResponse: true,
      });

      const rawBody = (await response.json().catch(() => null)) as
        | {
            user?: {
              id?: string;
              email?: string;
              name?: string;
              role?: string;
              status?: string;
              planTier?: string;
              twoFactorEnabled?: boolean;
            };
            code?: string;
            message?: string;
          }
        | null;

      if (!response.ok || !rawBody?.user?.id) {
        const errCode = rawBody?.code ?? "";
        const errMsg = rawBody?.message ?? "Unable to register account.";
        if (
          response.status === 409 ||
          errCode.includes("USER_ALREADY_EXISTS") ||
          errMsg.toLowerCase().includes("already exists")
        ) {
          throw conflictError("An account with this email address already exists.");
        }
        if (response.status === 403 || errCode === "INVITE_REQUIRED") {
          throw forbiddenError(errMsg, "INVITE_REQUIRED");
        }
        throw validationError(errMsg);
      }

      const [dbUser] = await db
        .select({
          id: authUsers.id,
          email: authUsers.email,
          name: authUsers.name,
          role: authUsers.role,
          status: authUsers.status,
          planTier: authUsers.planTier,
          twoFactorEnabled: authUsers.twoFactorEnabled,
        })
        .from(authUsers)
        .where(eq(authUsers.id, rawBody.user.id))
        .limit(1);

      const userDto: SessionUserDto = dbUser ?? {
        id: rawBody.user.id,
        email: rawBody.user.email ?? input.email,
        name: rawBody.user.name ?? input.name,
        role: "USER",
        status: "ACTIVE",
        planTier: "FREE",
        twoFactorEnabled: false,
      };

      return {
        user: userDto,
        responseHeaders: response.headers,
      };
    },
  };
}

export async function registerWithInviteGate(
  input: RegisterInput,
  headers: Headers,
  customDeps?: Partial<InviteGateDeps>,
): Promise<{ user: SessionUserDto; responseHeaders: Headers }> {
  const flags = getFeatureFlags();
  const deps = {
    ...(customDeps?.claimInvite &&
    customDeps.markInviteUsed &&
    customDeps.releaseInvite &&
    customDeps.signUpEmail
      ? (customDeps as InviteGateDeps)
      : createDefaultInviteDeps(getDb())),
    ...customDeps,
  };

  let claimedInviteId: string | null = null;

  if (flags.inviteOnlyMode) {
    if (!input.inviteCode || input.inviteCode.trim().length === 0) {
      throw forbiddenError(
        "Invite-only registration is enabled. An invite code is required.",
        "INVITE_REQUIRED",
      );
    }

    const codeHash = hashInviteCode(input.inviteCode);
    const claimed = await deps.claimInvite(codeHash);
    if (!claimed) {
      throw forbiddenError(
        "Invite code is invalid, expired, or has already been redeemed.",
        "INVITE_INVALID",
      );
    }
    claimedInviteId = claimed.id;
  }

  try {
    const result = await runWithClaimedInvite(claimedInviteId ?? "open-registration", () =>
      deps.signUpEmail(
        {
          email: input.email.trim().toLowerCase(),
          password: input.password,
          name: input.name.trim(),
        },
        headers,
      ),
    );

    if (claimedInviteId) {
      await deps.markInviteUsed(claimedInviteId, result.user.id);
    }

    return result;
  } catch (error) {
    if (claimedInviteId) {
      await deps.releaseInvite(claimedInviteId).catch(() => {});
    }
    if (error instanceof AppError) {
      throw error;
    }
    throw validationError("Unable to complete account registration.");
  }
}
