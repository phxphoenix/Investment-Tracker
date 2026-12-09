import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { headers as nextHeaders } from "next/headers";
import type { PlanTier, SessionUserDto, UserRole, UserStatus } from "@/contracts/auth";
import { getDb, type AppDatabase } from "@/db/client";
import { withTenantTransactionOn } from "@/db/rls";
import { adminAuditLogs, authUsers, supportConsents } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { requireEnvVar } from "@/lib/env";
import { forbiddenError, unauthorizedError } from "@/lib/errors";
import { getFeatureFlags } from "@/lib/feature-flags";
import { appMetrics } from "@/lib/telemetry";

export const IMPERSONATION_COOKIE_NAME = "vestra_impersonation";

export interface ImpersonationCookiePayload {
  adminId: string;
  adminSessionId: string;
  targetUserId: string;
  targetEmail: string;
  consentId: string;
  expiresAt: string;
}

export interface PortfolioPrincipal {
  tenantUserId: string;
  actorUserId: string;
  actorEmail: string;
  actorRole: UserRole;
  isImpersonated: boolean;
  consentId: string | null;
  targetEmail: string | null;
  impersonationExpiresAt: Date | null;
}

export interface AdminPrincipal {
  adminId: string;
  email: string;
  name: string;
  sessionId: string;
  ipHash: string;
}

export interface AuthenticatedSessionContext {
  sessionId: string;
  user: SessionUserDto;
}

export interface AuditLogInput {
  adminId: string;
  targetUserId?: string | null;
  consentId?: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  metadataJson?: Record<string, unknown>;
  ipHash: string;
}

function getSigningSecret(overrideSecret?: string): string {
  return overrideSecret ?? requireEnvVar("BETTER_AUTH_SECRET");
}

export function hashClientIp(
  ipAddress: string | null | undefined,
  secret?: string,
): string {
  const normalized = ipAddress?.trim() || "unknown";
  const key = secret ?? process.env.BETTER_AUTH_SECRET ?? "vestra-audit-ip-salt";
  return createHmac("sha256", key).update(normalized).digest("hex");
}

export function extractClientIp(requestHeaders: Headers): string | null {
  const realIp =
    requestHeaders.get("cf-connecting-ip")?.trim() ||
    requestHeaders.get("x-real-ip")?.trim();
  if (realIp && realIp.length <= 64 && /^[a-fA-F0-9.:%]+$/.test(realIp)) {
    return realIp;
  }

  const forwarded = requestHeaders.get("x-forwarded-for");
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && part.length <= 64 && /^[a-fA-F0-9.:%]+$/.test(part));
    if (hops.length > 0) {
      const trustedCountRaw = Number.parseInt(process.env.TRUSTED_PROXY_COUNT ?? "1", 10);
      const trustedCount =
        Number.isFinite(trustedCountRaw) && trustedCountRaw >= 1 ? trustedCountRaw : 1;
      const targetIndex = Math.max(0, hops.length - trustedCount);
      return hops[targetIndex] ?? null;
    }
  }
  return null;
}

export function extractCookieValue(
  cookieHeader: string | null | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    if (name === cookieName) {
      const rawValue = part.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
  }
  return null;
}

export function signImpersonationCookie(
  payload: ImpersonationCookiePayload,
  secret?: string,
): string {
  const signingSecret = getSigningSecret(secret);
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", signingSecret)
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${signature}`;
}

export function verifyImpersonationCookie(
  cookieValue: string | null | undefined,
  secret?: string,
): ImpersonationCookiePayload | null {
  if (!cookieValue) {
    return null;
  }
  const dotIdx = cookieValue.indexOf(".");
  if (dotIdx <= 0 || dotIdx === cookieValue.length - 1) {
    return null;
  }
  const encoded = cookieValue.slice(0, dotIdx);
  const providedSig = cookieValue.slice(dotIdx + 1);
  const signingSecret = getSigningSecret(secret);
  const expectedSig = createHmac("sha256", signingSecret)
    .update(encoded)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as Partial<ImpersonationCookiePayload>;
    if (
      !parsed.adminId ||
      !parsed.adminSessionId ||
      !parsed.targetUserId ||
      !parsed.targetEmail ||
      !parsed.consentId ||
      !parsed.expiresAt
    ) {
      return null;
    }
    const expiresMs = Date.parse(parsed.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      return null;
    }
    return parsed as ImpersonationCookiePayload;
  } catch {
    return null;
  }
}

export async function writeAdminAuditLog(
  entry: AuditLogInput,
  executor?: AppDatabase,
): Promise<void> {
  const db = executor ?? getDb();
  await db.insert(adminAuditLogs).values({
    adminId: entry.adminId,
    targetUserId: entry.targetUserId ?? null,
    consentId: entry.consentId ?? null,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId,
    metadataJson: entry.metadataJson ?? {},
    ipHash: entry.ipHash,
  });
}

export async function verifyConsentActiveInDb(
  targetUserId: string,
  consentId: string,
  executor?: AppDatabase,
): Promise<boolean> {
  const db = executor ?? getDb();
  const row = await withTenantTransactionOn(db, targetUserId, async (tx) => {
    const [found] = await tx
      .select({ id: supportConsents.id })
      .from(supportConsents)
      .where(
        and(
          eq(supportConsents.id, consentId),
          eq(supportConsents.userId, targetUserId),
          isNull(supportConsents.revokedAt),
          gt(supportConsents.expiresAt, sql`NOW()`),
        ),
      )
      .limit(1);
    return found ?? null;
  });
  return row !== null;
}

export async function resolvePortfolioPrincipal(options: {
  session: AuthenticatedSessionContext | null;
  headers: Headers;
  requestPath: string;
  db?: AppDatabase;
  secret?: string;
  auditWriter?: (entry: AuditLogInput) => Promise<void>;
  verifyConsentActive?: (targetUserId: string, consentId: string) => Promise<boolean>;
}): Promise<PortfolioPrincipal> {
  const { session, headers, requestPath } = options;
  if (!session) {
    throw unauthorizedError("Authentication required.");
  }

  const { user, sessionId } = session;
  if (user.status !== "ACTIVE") {
    throw forbiddenError("Account is suspended or pending approval.");
  }

  if (user.role === "USER") {
    return {
      tenantUserId: user.id,
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: "USER",
      isImpersonated: false,
      consentId: null,
      targetEmail: null,
      impersonationExpiresAt: null,
    };
  }

  const flags = getFeatureFlags();
  const ipHash = hashClientIp(extractClientIp(headers), options.secret);
  const auditWriter =
    options.auditWriter ?? ((entry) => writeAdminAuditLog(entry, options.db));
  const verifyConsent =
    options.verifyConsentActive ??
    ((targetUserId, consentId) =>
      verifyConsentActiveInDb(targetUserId, consentId, options.db));

  if (flags.adminImpersonation) {
    const rawCookie = extractCookieValue(
      headers.get("cookie"),
      IMPERSONATION_COOKIE_NAME,
    );
    const parsedCookie = verifyImpersonationCookie(rawCookie, options.secret);

    if (
      parsedCookie &&
      parsedCookie.adminId === user.id &&
      parsedCookie.adminSessionId === sessionId
    ) {
      const active = await verifyConsent(
        parsedCookie.targetUserId,
        parsedCookie.consentId,
      );
      if (active) {
        await auditWriter({
          adminId: user.id,
          targetUserId: parsedCookie.targetUserId,
          consentId: parsedCookie.consentId,
          action: "IMPERSONATED_PORTFOLIO_ACCESS",
          resourceType: "portfolio",
          resourceId: requestPath,
          ipHash,
        });

        return {
          tenantUserId: parsedCookie.targetUserId,
          actorUserId: user.id,
          actorEmail: user.email,
          actorRole: "ADMIN",
          isImpersonated: true,
          consentId: parsedCookie.consentId,
          targetEmail: parsedCookie.targetEmail,
          impersonationExpiresAt: new Date(parsedCookie.expiresAt),
        };
      }
    }
  }

  appMetrics.adminAccessDeniedTotal.add(1);
  await auditWriter({
    adminId: user.id,
    action: "ADMIN_PORTFOLIO_ACCESS_DENIED",
    resourceType: "portfolio",
    resourceId: requestPath,
    ipHash,
  });

  throw forbiddenError(
    "Administrators have zero default access to user portfolios. An active user support consent token is required.",
    "ADMIN_CONSENT_REQUIRED",
  );
}

export function resolveAdminPrincipal(
  session: AuthenticatedSessionContext | null,
  requestHeaders: Headers,
  secret?: string,
): AdminPrincipal {
  if (!session) {
    throw unauthorizedError("Authentication required.");
  }
  if (session.user.status !== "ACTIVE") {
    throw forbiddenError("Account is suspended or pending approval.");
  }
  if (session.user.role !== "ADMIN") {
    throw forbiddenError("Administrator privileges are required.");
  }
  return {
    adminId: session.user.id,
    email: session.user.email,
    name: session.user.name,
    sessionId: session.sessionId,
    ipHash: hashClientIp(extractClientIp(requestHeaders), secret),
  };
}

export async function resolveSessionFromHeaders(
  requestHeaders: Headers,
): Promise<AuthenticatedSessionContext | null> {
  const cookieHeader = requestHeaders.get("cookie");
  const hasSessionCookie = Boolean(
    extractCookieValue(cookieHeader, "better-auth.session_token") ||
      extractCookieValue(cookieHeader, "__Secure-better-auth.session_token"),
  );
  if (!hasSessionCookie) {
    return null;
  }

  const auth = getAuth();
  const sessionRes = await auth.api.getSession({ headers: requestHeaders });
  if (!sessionRes?.session || !sessionRes.user) {
    return null;
  }

  const db = getDb();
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
    .where(eq(authUsers.id, sessionRes.user.id))
    .limit(1);

  if (!dbUser) {
    return null;
  }

  return {
    sessionId: sessionRes.session.id,
    user: {
      id: dbUser.id,
      email: dbUser.email,
      name: dbUser.name,
      role: dbUser.role as UserRole,
      status: dbUser.status as UserStatus,
      planTier: dbUser.planTier as PlanTier,
      twoFactorEnabled: dbUser.twoFactorEnabled,
    },
  };
}

async function getHeadersFromRequestOrNext(request?: Request): Promise<Headers> {
  if (request) {
    return request.headers;
  }
  return await nextHeaders();
}

export async function getSessionPrincipal(
  requestHeaders?: Headers,
): Promise<SessionUserDto | null> {
  const hdrs = requestHeaders ?? (await nextHeaders());
  const resolved = await resolveSessionFromHeaders(hdrs);
  return resolved?.user ?? null;
}

export async function requirePortfolioPrincipal(
  request?: Request,
): Promise<PortfolioPrincipal> {
  const hdrs = await getHeadersFromRequestOrNext(request);
  const session = await resolveSessionFromHeaders(hdrs);
  const requestPath = request ? new URL(request.url).pathname : "server-component";

  return resolvePortfolioPrincipal({
    session,
    headers: hdrs,
    requestPath,
  });
}

export async function requireAdmin(request?: Request): Promise<AdminPrincipal> {
  const hdrs = await getHeadersFromRequestOrNext(request);
  const session = await resolveSessionFromHeaders(hdrs);
  return resolveAdminPrincipal(session, hdrs);
}

export async function requireDirectUserPrincipal(
  request?: Request,
): Promise<SessionUserDto> {
  const hdrs = await getHeadersFromRequestOrNext(request);
  const session = await resolveSessionFromHeaders(hdrs);
  if (!session) {
    throw unauthorizedError("Authentication required.");
  }
  if (session.user.status !== "ACTIVE") {
    throw forbiddenError("Account is suspended or pending approval.");
  }
  if (session.user.role !== "USER") {
    throw forbiddenError(
      "Only standard portfolio owners can manage support consent tokens.",
    );
  }
  return session.user;
}
