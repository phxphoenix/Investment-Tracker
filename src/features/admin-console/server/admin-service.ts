import { randomBytes } from "node:crypto";
import { and, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { PlanTier, UserRole, UserStatus } from "@/contracts/auth";
import type {
  AdminUserSummaryDto,
  CreatedInviteDto,
  ImpersonationStatusDto,
  InviteCodeDto,
} from "@/contracts/admin";
import type {
  AssetClass,
  CreateInstrumentInput,
} from "@/contracts/instruments";
import { getDb, type AppDatabase } from "@/db/client";
import type { DbExecutor } from "@/db/rls";
import {
  adminAuditLogs,
  authTwoFactors,
  authUsers,
  corporateActions,
  fxRates,
  instruments,
  marketPrices,
  marketSyncLogs,
  inviteCodes,
} from "@/db/schema";
import { hashSupportConsentToken } from "@/features/auth-access/server/consent-service";
import { hashInviteCode } from "@/features/auth-access/server/invite-service";
import {
  IMPERSONATION_COOKIE_NAME,
  extractCookieValue,
  signImpersonationCookie,
  verifyConsentActiveInDb,
  verifyImpersonationCookie,
  writeAdminAuditLog,
  type AdminPrincipal,
  type AuditLogInput,
} from "@/lib/auth-guards";
import { formatFixed8 } from "@/lib/decimal";
import { getServerEnv } from "@/lib/env";
import {
  conflictError,
  forbiddenError,
  notFoundError,
} from "@/lib/errors";
import { getFeatureFlags } from "@/lib/feature-flags";
import { runMarketSync, type SyncRunResult } from "@/worker/sync-runner";
import type {
  AdminAuditLogViewDto,
  AdminAuditLogsPageDto,
  AdminAuditLogsQuery,
  AdminConsoleBootstrapDto,
  AdminCorporateSplitBody,
  AdminInstrumentDto,
  AdminUpdateInstrumentBody,
  AdminUpdateUserBody,
  CorporateActionDto,
  DataHealthSummaryDto,
  StaleTickerDto,
} from "../contracts";

function extractPgErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") {
    return null;
  }
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") {
    return direct;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string") {
      return nested;
    }
  }
  return null;
}

async function insertAuditEntry(
  executor: DbExecutor,
  entry: AuditLogInput,
): Promise<void> {
  await executor.insert(adminAuditLogs).values({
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

function toAdminInstrumentDto(row: {
  id: string;
  isin: string | null;
  ticker: string;
  mic: string;
  name: string;
  assetClass: AssetClass;
  listingCountry: string;
  exposureRegion: string;
  currency: string;
  isActive: boolean;
  price: string | null;
  priceCurrency: string | null;
  priceFetchedAt: Date | null;
  priceStatus: "FRESH" | "ERROR" | null;
  priceProvider: string | null;
  lastError: string | null;
}): AdminInstrumentDto {
  return {
    id: row.id,
    isin: row.isin,
    ticker: row.ticker,
    mic: row.mic,
    name: row.name,
    assetClass: row.assetClass,
    listingCountry: row.listingCountry,
    exposureRegion: row.exposureRegion,
    currency: row.currency.trim().toUpperCase(),
    isActive: row.isActive,
    cachedPrice: row.price,
    priceCurrency: row.priceCurrency ? row.priceCurrency.trim().toUpperCase() : null,
    priceFetchedAt: row.priceFetchedAt ? row.priceFetchedAt.toISOString() : null,
    priceStatus: row.priceStatus,
    priceProvider: row.priceProvider,
    lastError: row.lastError,
  };
}

export async function listAdminInstruments(
  filters?: { q?: string; assetClass?: AssetClass; activeOnly?: boolean },
  executor?: AppDatabase,
): Promise<AdminInstrumentDto[]> {
  const db = executor ?? getDb();
  const conditions = [];
  if (filters?.assetClass) {
    conditions.push(eq(instruments.assetClass, filters.assetClass));
  }
  if (filters?.activeOnly) {
    conditions.push(eq(instruments.isActive, true));
  }
  if (filters?.q?.trim()) {
    const pattern = `%${filters.q.trim()}%`;
    conditions.push(
      or(
        ilike(instruments.ticker, pattern),
        ilike(instruments.name, pattern),
        ilike(instruments.mic, pattern),
        ilike(instruments.isin, pattern),
      ),
    );
  }

  const rows = await db
    .select({
      id: instruments.id,
      isin: instruments.isin,
      ticker: instruments.ticker,
      mic: instruments.mic,
      name: instruments.name,
      assetClass: instruments.assetClass,
      listingCountry: instruments.listingCountry,
      exposureRegion: instruments.exposureRegion,
      currency: instruments.currency,
      isActive: instruments.isActive,
      price: marketPrices.price,
      priceCurrency: marketPrices.currency,
      priceFetchedAt: marketPrices.fetchedAt,
      priceStatus: marketPrices.status,
      priceProvider: marketPrices.provider,
      lastError: marketPrices.lastError,
    })
    .from(instruments)
    .leftJoin(marketPrices, eq(marketPrices.instrumentId, instruments.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(instruments.ticker, instruments.mic);

  return rows.map(toAdminInstrumentDto);
}

export async function listCorporateActions(
  executor?: AppDatabase,
): Promise<CorporateActionDto[]> {
  const db = executor ?? getDb();
  const rows = await db
    .select({
      id: corporateActions.id,
      instrumentId: corporateActions.instrumentId,
      ticker: instruments.ticker,
      mic: instruments.mic,
      actionType: corporateActions.actionType,
      effectiveDate: corporateActions.effectiveDate,
      splitRatio: corporateActions.splitRatio,
      notes: corporateActions.notes,
      createdAt: corporateActions.createdAt,
    })
    .from(corporateActions)
    .innerJoin(instruments, eq(instruments.id, corporateActions.instrumentId))
    .orderBy(desc(corporateActions.effectiveDate), desc(corporateActions.createdAt))
    .limit(50);

  return rows.map((row) => ({
    id: row.id,
    instrumentId: row.instrumentId,
    ticker: row.ticker,
    mic: row.mic,
    actionType: row.actionType,
    effectiveDate: row.effectiveDate,
    splitRatio: row.splitRatio,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function createAdminInstrument(
  admin: AdminPrincipal,
  input: CreateInstrumentInput,
  executor?: AppDatabase,
): Promise<AdminInstrumentDto> {
  const db = executor ?? getDb();
  const ticker = input.ticker.trim().toUpperCase();
  const mic = input.mic.trim().toUpperCase();
  const currency = input.currency.trim().toUpperCase();
  const isin = input.isin?.trim() ? input.isin.trim().toUpperCase() : null;

  try {
    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(instruments)
        .values({
          isin,
          ticker,
          mic,
          name: input.name.trim(),
          assetClass: input.assetClass,
          listingCountry: input.listingCountry.trim(),
          exposureRegion: input.exposureRegion.trim(),
          currency,
          isActive: input.isActive,
        })
        .returning();

      if (!row) {
        throw new Error("Failed to insert global instrument.");
      }

      await insertAuditEntry(tx, {
        adminId: admin.adminId,
        action: "GLOBAL_INSTRUMENT_CREATED",
        resourceType: "instrument",
        resourceId: row.id,
        metadataJson: {
          ticker: row.ticker,
          mic: row.mic,
          assetClass: row.assetClass,
          currency: row.currency.trim(),
        },
        ipHash: admin.ipHash,
      });

      return row;
    });

    return toAdminInstrumentDto({
      ...created,
      price: null,
      priceCurrency: null,
      priceFetchedAt: null,
      priceStatus: null,
      priceProvider: null,
      lastError: null,
    });
  } catch (error) {
    if (extractPgErrorCode(error) === "23505") {
      throw conflictError(
        `Instrument ${ticker} (${mic}) already exists in the global dictionary.`,
      );
    }
    throw error;
  }
}

export async function updateAdminInstrument(
  admin: AdminPrincipal,
  instrumentId: string,
  input: AdminUpdateInstrumentBody,
  executor?: AppDatabase,
): Promise<AdminInstrumentDto> {
  const db = executor ?? getDb();

  const updated = await db.transaction(async (tx) => {
    const patchValues: Partial<typeof instruments.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.isin !== undefined) {
      patchValues.isin = input.isin?.trim()
        ? input.isin.trim().toUpperCase()
        : null;
    }
    if (input.name !== undefined) {
      patchValues.name = input.name.trim();
    }
    if (input.assetClass !== undefined) {
      patchValues.assetClass = input.assetClass;
    }
    if (input.listingCountry !== undefined) {
      patchValues.listingCountry = input.listingCountry.trim();
    }
    if (input.exposureRegion !== undefined) {
      patchValues.exposureRegion = input.exposureRegion.trim();
    }
    if (input.currency !== undefined) {
      patchValues.currency = input.currency.trim().toUpperCase();
    }
    if (input.isActive !== undefined) {
      patchValues.isActive = input.isActive;
    }

    const [row] = await tx
      .update(instruments)
      .set(patchValues)
      .where(eq(instruments.id, instrumentId))
      .returning();

    if (!row) {
      throw notFoundError("Global instrument not found.");
    }

    await insertAuditEntry(tx, {
      adminId: admin.adminId,
      action: "GLOBAL_INSTRUMENT_UPDATED",
      resourceType: "instrument",
      resourceId: row.id,
      metadataJson: {
        ticker: row.ticker,
        mic: row.mic,
        updatedFields: Object.keys(input),
      },
      ipHash: admin.ipHash,
    });

    return row;
  });

  const [priceRow] = await db
    .select()
    .from(marketPrices)
    .where(eq(marketPrices.instrumentId, updated.id))
    .limit(1);

  return toAdminInstrumentDto({
    ...updated,
    price: priceRow?.price ?? null,
    priceCurrency: priceRow?.currency ?? null,
    priceFetchedAt: priceRow?.fetchedAt ?? null,
    priceStatus: priceRow?.status ?? null,
    priceProvider: priceRow?.provider ?? null,
    lastError: priceRow?.lastError ?? null,
  });
}

export async function recordCorporateSplit(
  admin: AdminPrincipal,
  instrumentId: string,
  input: AdminCorporateSplitBody,
  executor?: AppDatabase,
): Promise<CorporateActionDto> {
  const db = executor ?? getDb();
  const normalizedRatio = formatFixed8(input.splitRatio);

  return db.transaction(async (tx) => {
    const [inst] = await tx
      .select({
        id: instruments.id,
        ticker: instruments.ticker,
        mic: instruments.mic,
      })
      .from(instruments)
      .where(eq(instruments.id, instrumentId))
      .limit(1);

    if (!inst) {
      throw notFoundError("Global instrument not found.");
    }

    const [created] = await tx
      .insert(corporateActions)
      .values({
        instrumentId: inst.id,
        actionType: "SPLIT",
        effectiveDate: input.effectiveDate,
        splitRatio: normalizedRatio,
        notes: input.notes?.trim() || null,
        createdBy: admin.adminId,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to record corporate split action.");
    }

    await insertAuditEntry(tx, {
      adminId: admin.adminId,
      action: "GLOBAL_SPLIT_PUBLISHED",
      resourceType: "corporate_action",
      resourceId: created.id,
      metadataJson: {
        instrumentId: inst.id,
        ticker: inst.ticker,
        mic: inst.mic,
        effectiveDate: created.effectiveDate,
        splitRatio: created.splitRatio,
      },
      ipHash: admin.ipHash,
    });

    return {
      id: created.id,
      instrumentId: created.instrumentId,
      ticker: inst.ticker,
      mic: inst.mic,
      actionType: created.actionType,
      effectiveDate: created.effectiveDate,
      splitRatio: created.splitRatio,
      notes: created.notes,
      createdAt: created.createdAt.toISOString(),
    };
  });
}

export async function getMarketDataHealth(
  executor?: AppDatabase,
): Promise<DataHealthSummaryDto> {
  const db = executor ?? getDb();
  const env = getServerEnv();
  const staleThresholdMinutes = env.STALE_QUOTE_MINUTES;
  const staleCutoffMs = Date.now() - staleThresholdMinutes * 60_000;

  let activeTargetsCount = 0;
  try {
    const targetsRes = await db.execute(
      sql`SELECT instrument_id FROM get_active_sync_targets()`,
    );
    activeTargetsCount = (targetsRes.rows ?? []).length;
  } catch {
    activeTargetsCount = 0;
  }

  const instPriceRows = await db
    .select({
      instrumentId: instruments.id,
      ticker: instruments.ticker,
      mic: instruments.mic,
      assetClass: instruments.assetClass,
      currency: instruments.currency,
      priceStatus: marketPrices.status,
      provider: marketPrices.provider,
      fetchedAt: marketPrices.fetchedAt,
      lastError: marketPrices.lastError,
    })
    .from(instruments)
    .leftJoin(marketPrices, eq(marketPrices.instrumentId, instruments.id))
    .where(eq(instruments.isActive, true))
    .orderBy(instruments.ticker);

  let freshCount = 0;
  let staleOrErrorCount = 0;
  const staleTickers: StaleTickerDto[] = [];

  for (const row of instPriceRows) {
    if (row.assetClass === "Cash") {
      continue;
    }
    const isFresh =
      row.priceStatus === "FRESH" &&
      row.fetchedAt !== null &&
      row.fetchedAt.getTime() >= staleCutoffMs;

    if (isFresh) {
      freshCount += 1;
    } else {
      staleOrErrorCount += 1;
      staleTickers.push({
        instrumentId: row.instrumentId,
        ticker: row.ticker,
        mic: row.mic,
        currency: row.currency.trim().toUpperCase(),
        provider: row.provider,
        status: row.priceStatus ?? "MISSING",
        fetchedAt: row.fetchedAt ? row.fetchedAt.toISOString() : null,
        lastError: row.lastError,
      });
    }
  }

  const syncLogRows = await db
    .select()
    .from(marketSyncLogs)
    .orderBy(desc(marketSyncLogs.startedAt))
    .limit(20);

  const [latestFx] = await db
    .select({ fetchedAt: fxRates.fetchedAt })
    .from(fxRates)
    .orderBy(desc(fxRates.fetchedAt))
    .limit(1);

  const latestLog = syncLogRows[0];

  return {
    activeTargetsCount,
    freshCount,
    staleOrErrorCount,
    staleThresholdMinutes,
    lastSyncAt: latestLog
      ? (latestLog.finishedAt ?? latestLog.startedAt).toISOString()
      : null,
    lastNbpFxAt: latestFx ? latestFx.fetchedAt.toISOString() : null,
    staleTickers,
    recentSyncLogs: syncLogRows.map((log) => ({
      id: log.id,
      provider: log.provider,
      status: log.status,
      tickersAttempted: log.tickersAttempted,
      tickersSucceeded: log.tickersSucceeded,
      tickersFailed: log.tickersFailed,
      errorSummary: log.errorSummary,
      startedAt: log.startedAt.toISOString(),
      finishedAt: log.finishedAt ? log.finishedAt.toISOString() : null,
    })),
  };
}

export async function triggerManualMarketSync(
  admin: AdminPrincipal,
  executor?: AppDatabase,
): Promise<{ syncResult: SyncRunResult; dataHealth: DataHealthSummaryDto }> {
  const db = executor ?? getDb();
  const syncResult = await runMarketSync({ force: true });

  await writeAdminAuditLog(
    {
      adminId: admin.adminId,
      action: "MANUAL_MARKET_SYNC_TRIGGERED",
      resourceType: "market_sync",
      resourceId: "manual-run",
      metadataJson: {
        targetsCount: syncResult.targetsCount,
        quotesSucceeded: syncResult.quotesSucceeded,
        quotesFailed: syncResult.quotesFailed,
        fxRatesUpserted: syncResult.fxRatesUpserted,
      },
      ipHash: admin.ipHash,
    },
    db,
  );

  const dataHealth = await getMarketDataHealth(db);
  return { syncResult, dataHealth };
}

export async function listInvites(
  executor?: AppDatabase,
): Promise<InviteCodeDto[]> {
  const db = executor ?? getDb();
  const rows = await db
    .select({
      id: inviteCodes.id,
      codePrefix: inviteCodes.codePrefix,
      createdBy: inviteCodes.createdBy,
      usedBy: inviteCodes.usedBy,
      expiresAt: inviteCodes.expiresAt,
      usedAt: inviteCodes.usedAt,
      createdAt: inviteCodes.createdAt,
    })
    .from(inviteCodes)
    .orderBy(desc(inviteCodes.createdAt))
    .limit(50);

  return rows.map((row) => ({
    id: row.id,
    codePrefix: row.codePrefix,
    createdBy: row.createdBy,
    usedBy: row.usedBy,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    usedAt: row.usedAt ? row.usedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function createAdminInvite(
  admin: AdminPrincipal,
  expiresInDays: number,
  executor?: AppDatabase,
): Promise<CreatedInviteDto> {
  const db = executor ?? getDb();
  const part1 = randomBytes(3).toString("hex").toUpperCase();
  const part2 = randomBytes(3).toString("hex").toUpperCase();
  const rawCode = `VSTR-${part1}-${part2}`;
  const codeHash = hashInviteCode(rawCode);
  const codePrefix = rawCode.slice(0, 9);
  const expiresAt = new Date(Date.now() + expiresInDays * 86_400_000);

  const inserted = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(inviteCodes)
      .values({
        codeHash,
        codePrefix,
        createdBy: admin.adminId,
        expiresAt,
      })
      .returning({
        id: inviteCodes.id,
        codePrefix: inviteCodes.codePrefix,
        createdBy: inviteCodes.createdBy,
        usedBy: inviteCodes.usedBy,
        expiresAt: inviteCodes.expiresAt,
        usedAt: inviteCodes.usedAt,
        createdAt: inviteCodes.createdAt,
      });

    if (!row) {
      throw new Error("Failed to create invite code.");
    }

    await insertAuditEntry(tx, {
      adminId: admin.adminId,
      action: "INVITE_CODE_GENERATED",
      resourceType: "invite_code",
      resourceId: row.id,
      metadataJson: {
        codePrefix: row.codePrefix,
        expiresInDays,
      },
      ipHash: admin.ipHash,
    });

    return row;
  });

  return {
    id: inserted.id,
    codePrefix: inserted.codePrefix,
    createdBy: inserted.createdBy,
    usedBy: inserted.usedBy,
    expiresAt: inserted.expiresAt ? inserted.expiresAt.toISOString() : null,
    usedAt: inserted.usedAt ? inserted.usedAt.toISOString() : null,
    createdAt: inserted.createdAt.toISOString(),
    inviteCode: rawCode,
  };
}

/**
 * Privacy-by-Design (AC-25): returns safe user access metadata ONLY.
 * Never queries broker_accounts, transactions, holdings, or auth secrets.
 */
export async function listAdminUsers(
  executor?: AppDatabase,
): Promise<AdminUserSummaryDto[]> {
  const db = executor ?? getDb();
  const rows = await db
    .select({
      id: authUsers.id,
      email: authUsers.email,
      name: authUsers.name,
      role: authUsers.role,
      status: authUsers.status,
      planTier: authUsers.planTier,
      twoFactorEnabled: authUsers.twoFactorEnabled,
      createdAt: authUsers.createdAt,
    })
    .from(authUsers)
    .orderBy(desc(authUsers.createdAt))
    .limit(200);

  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role as UserRole,
    status: row.status as UserStatus,
    planTier: row.planTier as PlanTier,
    twoFactorEnabled: row.twoFactorEnabled,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function updateAdminUser(
  admin: AdminPrincipal,
  targetUserId: string,
  input: AdminUpdateUserBody,
  executor?: AppDatabase,
): Promise<AdminUserSummaryDto> {
  const db = executor ?? getDb();

  if (targetUserId === admin.adminId && input.status === "SUSPENDED") {
    throw conflictError("Administrators cannot suspend their own active account.");
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: authUsers.id,
        email: authUsers.email,
        name: authUsers.name,
        role: authUsers.role,
        status: authUsers.status,
        planTier: authUsers.planTier,
        twoFactorEnabled: authUsers.twoFactorEnabled,
        createdAt: authUsers.createdAt,
      })
      .from(authUsers)
      .where(eq(authUsers.id, targetUserId))
      .limit(1);

    if (!existing) {
      throw notFoundError("User account not found.");
    }

    const patchValues: Partial<typeof authUsers.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (input.status !== undefined) {
      patchValues.status = input.status;
    }
    if (input.planTier !== undefined) {
      patchValues.planTier = input.planTier;
    }
    if (input.resetTwoFactor === true) {
      patchValues.twoFactorEnabled = false;
    }

    const [updated] = await tx
      .update(authUsers)
      .set(patchValues)
      .where(eq(authUsers.id, targetUserId))
      .returning({
        id: authUsers.id,
        email: authUsers.email,
        name: authUsers.name,
        role: authUsers.role,
        status: authUsers.status,
        planTier: authUsers.planTier,
        twoFactorEnabled: authUsers.twoFactorEnabled,
        createdAt: authUsers.createdAt,
      });

    if (!updated) {
      throw notFoundError("User account not found.");
    }

    if (input.resetTwoFactor === true) {
      await tx
        .delete(authTwoFactors)
        .where(eq(authTwoFactors.userId, targetUserId));
    }

    const action =
      input.resetTwoFactor === true &&
      input.status === undefined &&
      input.planTier === undefined
        ? "USER_2FA_RESET"
        : input.status === "SUSPENDED"
          ? "USER_SUSPENDED"
          : input.status === "ACTIVE" && existing.status !== "ACTIVE"
            ? "USER_ACTIVATED"
            : "USER_ACCESS_UPDATED";

    await insertAuditEntry(tx, {
      adminId: admin.adminId,
      targetUserId,
      action,
      resourceType: "user",
      resourceId: targetUserId,
      metadataJson: {
        status: input.status ?? null,
        planTier: input.planTier ?? null,
        resetTwoFactor: input.resetTwoFactor === true,
      },
      ipHash: admin.ipHash,
    });

    return {
      id: updated.id,
      email: updated.email,
      name: updated.name,
      role: updated.role as UserRole,
      status: updated.status as UserStatus,
      planTier: updated.planTier as PlanTier,
      twoFactorEnabled: updated.twoFactorEnabled,
      createdAt: updated.createdAt.toISOString(),
    };
  });
}

interface RawVerifyConsentRow {
  consent_id: string;
  user_id: string;
  expires_at: Date | string;
}

export async function startAdminImpersonation(
  admin: AdminPrincipal,
  consentToken: string,
  executor?: AppDatabase,
  secret?: string,
): Promise<{
  status: ImpersonationStatusDto;
  cookieValue: string;
  maxAgeSeconds: number;
}> {
  const flags = getFeatureFlags();
  if (!flags.adminImpersonation) {
    throw forbiddenError(
      "Consent-based admin impersonation is disabled by FF_ADMIN_IMPERSONATION.",
    );
  }

  const db = executor ?? getDb();
  const tokenHash = hashSupportConsentToken(consentToken);

  const verified = await db.execute(
    sql`SELECT consent_id, user_id, expires_at FROM verify_support_consent(${tokenHash})`,
  );
  const row = (verified.rows ?? [])[0] as unknown as
    | RawVerifyConsentRow
    | undefined;

  if (!row) {
    await writeAdminAuditLog(
      {
        adminId: admin.adminId,
        action: "ADMIN_PORTFOLIO_ACCESS_DENIED",
        resourceType: "support_consent",
        resourceId: "invalid-or-expired-token",
        metadataJson: { reason: "CONSENT_INVALID" },
        ipHash: admin.ipHash,
      },
      db,
    );
    throw forbiddenError(
      "Support consent token is invalid, expired, or has been revoked.",
      "CONSENT_INVALID",
    );
  }

  const [targetUser] = await db
    .select({
      id: authUsers.id,
      email: authUsers.email,
      status: authUsers.status,
      role: authUsers.role,
    })
    .from(authUsers)
    .where(eq(authUsers.id, row.user_id))
    .limit(1);

  if (!targetUser || targetUser.status !== "ACTIVE" || targetUser.role !== "USER") {
    await writeAdminAuditLog(
      {
        adminId: admin.adminId,
        targetUserId: row.user_id,
        consentId: row.consent_id,
        action: "ADMIN_PORTFOLIO_ACCESS_DENIED",
        resourceType: "support_consent",
        resourceId: row.consent_id,
        metadataJson: { reason: "TARGET_USER_INELIGIBLE" },
        ipHash: admin.ipHash,
      },
      db,
    );
    throw forbiddenError(
      "Target user account is unavailable for consent-based support.",
      "CONSENT_INVALID",
    );
  }

  const expiresDate =
    row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
  const maxAgeSeconds = Math.max(
    1,
    Math.floor((expiresDate.getTime() - Date.now()) / 1000),
  );

  const cookieValue = signImpersonationCookie(
    {
      adminId: admin.adminId,
      adminSessionId: admin.sessionId,
      targetUserId: targetUser.id,
      targetEmail: targetUser.email,
      consentId: row.consent_id,
      expiresAt: expiresDate.toISOString(),
    },
    secret,
  );

  await writeAdminAuditLog(
    {
      adminId: admin.adminId,
      targetUserId: targetUser.id,
      consentId: row.consent_id,
      action: "IMPERSONATION_STARTED",
      resourceType: "support_consent",
      resourceId: row.consent_id,
      metadataJson: {
        expiresAt: expiresDate.toISOString(),
      },
      ipHash: admin.ipHash,
    },
    db,
  );

  return {
    status: {
      active: true,
      targetUserId: targetUser.id,
      targetEmail: targetUser.email,
      consentId: row.consent_id,
      expiresAt: expiresDate.toISOString(),
    },
    cookieValue,
    maxAgeSeconds,
  };
}

export async function stopAdminImpersonation(
  admin: AdminPrincipal,
  cookieHeader: string | null | undefined,
  executor?: AppDatabase,
  secret?: string,
): Promise<ImpersonationStatusDto> {
  const db = executor ?? getDb();
  const rawCookie = extractCookieValue(cookieHeader, IMPERSONATION_COOKIE_NAME);
  const parsed = verifyImpersonationCookie(rawCookie, secret);

  await writeAdminAuditLog(
    {
      adminId: admin.adminId,
      targetUserId: parsed?.targetUserId ?? null,
      consentId: parsed?.consentId ?? null,
      action: "IMPERSONATION_STOPPED",
      resourceType: "support_consent",
      resourceId: parsed?.consentId ?? "session-clear",
      ipHash: admin.ipHash,
    },
    db,
  );

  return { active: false };
}

export async function getAdminImpersonationStatus(
  admin: AdminPrincipal,
  cookieHeader: string | null | undefined,
  executor?: AppDatabase,
  secret?: string,
): Promise<ImpersonationStatusDto> {
  const flags = getFeatureFlags();
  if (!flags.adminImpersonation) {
    return { active: false };
  }
  const rawCookie = extractCookieValue(cookieHeader, IMPERSONATION_COOKIE_NAME);
  const parsed = verifyImpersonationCookie(rawCookie, secret);
  if (
    !parsed ||
    parsed.adminId !== admin.adminId ||
    parsed.adminSessionId !== admin.sessionId
  ) {
    return { active: false };
  }

  const db = executor ?? getDb();
  const active = await verifyConsentActiveInDb(
    parsed.targetUserId,
    parsed.consentId,
    db,
  );
  if (!active) {
    return { active: false };
  }

  return {
    active: true,
    targetUserId: parsed.targetUserId,
    targetEmail: parsed.targetEmail,
    consentId: parsed.consentId,
    expiresAt: parsed.expiresAt,
  };
}

export async function listAdminAuditLogs(
  query: AdminAuditLogsQuery,
  executor?: AppDatabase,
): Promise<AdminAuditLogsPageDto> {
  const db = executor ?? getDb();
  const limit = query.limit;
  const page = query.page;
  const offset = (page - 1) * limit;

  const whereClause = query.action?.trim()
    ? eq(adminAuditLogs.action, query.action.trim())
    : undefined;

  const [countRow] = await db
    .select({ total: count() })
    .from(adminAuditLogs)
    .where(whereClause);

  const total = Number(countRow?.total ?? 0);
  const rows = await db
    .select()
    .from(adminAuditLogs)
    .where(whereClause)
    .orderBy(desc(adminAuditLogs.createdAt))
    .limit(limit)
    .offset(offset);

  // Resolve actor/target emails safely for display without exposing secrets or portfolio metrics
  const userIds = new Set<string>();
  for (const r of rows) {
    userIds.add(r.adminId);
    if (r.targetUserId) {
      userIds.add(r.targetUserId);
    }
  }

  const emailByUserId = new Map<string, string>();
  if (userIds.size > 0) {
    const userRows = await db
      .select({ id: authUsers.id, email: authUsers.email })
      .from(authUsers)
      .where(inArray(authUsers.id, [...userIds]));
    for (const u of userRows) {
      emailByUserId.set(u.id, u.email);
    }
  }

  const items: AdminAuditLogViewDto[] = rows.map((row) => ({
    id: row.id,
    adminId: row.adminId,
    targetUserId: row.targetUserId,
    consentId: row.consentId,
    action: row.action,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    metadataJson: row.metadataJson,
    createdAt: row.createdAt.toISOString(),
    adminEmail: emailByUserId.get(row.adminId) ?? null,
    targetEmail: row.targetUserId
      ? (emailByUserId.get(row.targetUserId) ?? null)
      : null,
  }));

  return {
    items,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function getAdminConsoleBootstrap(
  admin: AdminPrincipal,
  cookieHeader: string | null | undefined,
  executor?: AppDatabase,
): Promise<AdminConsoleBootstrapDto> {
  const db = executor ?? getDb();
  const flags = getFeatureFlags();

  const [
    allInstruments,
    actions,
    dataHealth,
    users,
    invites,
    auditLogs,
    impersonationStatus,
  ] = await Promise.all([
    listAdminInstruments(undefined, db),
    listCorporateActions(db),
    getMarketDataHealth(db),
    listAdminUsers(db),
    listInvites(db),
    listAdminAuditLogs({ page: 1, limit: 25 }, db),
    getAdminImpersonationStatus(admin, cookieHeader, db),
  ]);

  return {
    adminEmail: admin.email,
    instruments: allInstruments,
    corporateActions: actions,
    dataHealth,
    users,
    invites,
    auditLogs,
    impersonationStatus,
    featureFlags: {
      adminImpersonation: flags.adminImpersonation,
      backgroundSyncEnabled: flags.backgroundSyncEnabled,
    },
  };
}
