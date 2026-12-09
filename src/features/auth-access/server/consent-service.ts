import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { ConsentSummaryDto, CreatedConsentDto } from "@/contracts/auth";
import { getDb, type AppDatabase } from "@/db/client";
import { withTenantTransactionOn } from "@/db/rls";
import { supportConsents } from "@/db/schema";
import { notFoundError } from "@/lib/errors";

export function hashSupportConsentToken(rawToken: string): string {
  return createHash("sha256").update(rawToken.trim()).digest("hex");
}

export function generateSupportConsentToken(): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = `cst_${randomBytes(24).toString("base64url")}`;
  return {
    rawToken,
    tokenHash: hashSupportConsentToken(rawToken),
  };
}

function toConsentSummary(row: {
  id: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}): ConsentSummaryDto {
  const now = Date.now();
  return {
    id: row.id,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    isActive: row.revokedAt === null && row.expiresAt.getTime() > now,
  };
}

export async function createSupportConsent(
  userId: string,
  ttlMinutes: number,
  executor?: AppDatabase,
): Promise<CreatedConsentDto> {
  const db = executor ?? getDb();
  const { rawToken, tokenHash } = generateSupportConsentToken();
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);

  const inserted = await withTenantTransactionOn(db, userId, async (tx) => {
    const [row] = await tx
      .insert(supportConsents)
      .values({
        userId,
        tokenHash,
        expiresAt,
      })
      .returning({
        id: supportConsents.id,
        expiresAt: supportConsents.expiresAt,
        revokedAt: supportConsents.revokedAt,
        createdAt: supportConsents.createdAt,
      });
    return row;
  });

  if (!inserted) {
    throw new Error("Failed to insert support consent record.");
  }

  return {
    ...toConsentSummary(inserted),
    consentToken: rawToken,
  };
}

export async function listSupportConsents(
  userId: string,
  executor?: AppDatabase,
): Promise<ConsentSummaryDto[]> {
  const db = executor ?? getDb();
  const rows = await withTenantTransactionOn(db, userId, async (tx) =>
    tx
      .select({
        id: supportConsents.id,
        expiresAt: supportConsents.expiresAt,
        revokedAt: supportConsents.revokedAt,
        createdAt: supportConsents.createdAt,
      })
      .from(supportConsents)
      .where(eq(supportConsents.userId, userId))
      .orderBy(desc(supportConsents.createdAt))
      .limit(25),
  );

  return rows.map(toConsentSummary);
}

export async function revokeSupportConsent(
  userId: string,
  consentId: string,
  executor?: AppDatabase,
): Promise<{ id: string }> {
  const db = executor ?? getDb();
  const updated = await withTenantTransactionOn(db, userId, async (tx) => {
    const [row] = await tx
      .update(supportConsents)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(supportConsents.id, consentId),
          eq(supportConsents.userId, userId),
          isNull(supportConsents.revokedAt),
        ),
      )
      .returning({ id: supportConsents.id });
    return row;
  });

  if (!updated) {
    throw notFoundError("Active support consent token not found.");
  }

  return updated;
}
