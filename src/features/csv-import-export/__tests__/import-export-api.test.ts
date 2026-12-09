import { randomUUID } from "node:crypto";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { withTenantTransactionOn } from "@/db/rls";
import { ImportCommitInputSchema } from "@/contracts/import-export";
import { computeCanonicalDedupHash as computeManualDedupHash } from "@/features/transaction-ledger/server/dedup";
import {
  commitImportForUser,
  previewImportForUser,
} from "@/features/csv-import-export/server/import-service";
import { exportTransactionsToUniversalCsv } from "@/features/csv-import-export/server/export-csv";
import { AppError } from "@/lib/errors";
import { GET as exportCsvRoute } from "@/app/api/export/csv/route";
import { POST as importPreviewRoute } from "@/app/api/import/preview/route";
import { POST as importCommitRoute } from "@/app/api/import/commit/route";

const { requirePortfolioPrincipalMock } = vi.hoisted(() => ({
  requirePortfolioPrincipalMock: vi.fn(),
}));

vi.mock("@/lib/auth-guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-guards")>();
  return {
    ...actual,
    requirePortfolioPrincipal: (...args: unknown[]) =>
      requirePortfolioPrincipalMock(...args),
  };
});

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

describe("Import/Export API Route Guardrails & Validation (AC-15, AC-16, AC-25)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects unauthenticated or admin-without-consent requests with 401/403 RFC 9457 Problem Details", async () => {
    requirePortfolioPrincipalMock.mockRejectedValueOnce(
      new AppError({
        code: "ADMIN_CONSENT_REQUIRED",
        status: 403,
        title: "Forbidden",
        detail: "Administrators have zero default access to user portfolios.",
      }),
    );

    const form = new FormData();
    form.set("preset", "UNIVERSAL_CSV");
    form.set("file", new File(["executed_at\n"], "test.csv", { type: "text/csv" }));

    const res = await importPreviewRoute(
      new Request("http://localhost/api/import/preview", {
        method: "POST",
        body: form,
      }),
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("Content-Type")).toContain("application/problem+json");
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("ADMIN_CONSENT_REQUIRED");

    requirePortfolioPrincipalMock.mockRejectedValueOnce(
      new AppError({
        code: "UNAUTHORIZED",
        status: 401,
        title: "Unauthorized",
        detail: "Authentication required.",
      }),
    );
    const exportRes = await exportCsvRoute(
      new Request("http://localhost/api/export/csv"),
    );
    expect(exportRes.status).toBe(401);
  });

  it("returns 413 for files > 10 MB and 415 for unsupported MIME/extensions on /api/import/preview (AC-15)", async () => {
    requirePortfolioPrincipalMock.mockResolvedValue({
      tenantUserId: "11111111-1111-4111-8111-111111111111",
      actorUserId: "11111111-1111-4111-8111-111111111111",
      actorEmail: "user@example.com",
      actorRole: "USER",
      isImpersonated: false,
      consentId: null,
      targetEmail: null,
      impersonationExpiresAt: null,
    });

    const oversized = new Uint8Array(10 * 1024 * 1024 + 10);
    const largeForm = new FormData();
    largeForm.set("preset", "UNIVERSAL_CSV");
    largeForm.set(
      "file",
      new File([oversized], "huge.csv", { type: "text/csv" }),
    );

    const largeRes = await importPreviewRoute(
      new Request("http://localhost/api/import/preview", {
        method: "POST",
        body: largeForm,
      }),
    );
    expect(largeRes.status).toBe(413);
    const largeBody = (await largeRes.json()) as { code: string };
    expect(largeBody.code).toBe("FILE_TOO_LARGE");

    requirePortfolioPrincipalMock.mockResolvedValue({
      tenantUserId: "11111111-1111-4111-8111-111111111111",
      actorUserId: "11111111-1111-4111-8111-111111111111",
      actorEmail: "user@example.com",
      actorRole: "USER",
      isImpersonated: false,
      consentId: null,
      targetEmail: null,
      impersonationExpiresAt: null,
    });

    const badMimeForm = new FormData();
    badMimeForm.set("preset", "UNIVERSAL_CSV");
    badMimeForm.set(
      "file",
      new File(["%PDF-1.7"], "statement.pdf", { type: "application/pdf" }),
    );

    const badMimeRes = await importPreviewRoute(
      new Request("http://localhost/api/import/preview", {
        method: "POST",
        body: badMimeForm,
      }),
    );
    expect(badMimeRes.status).toBe(415);
    const badMimeBody = (await badMimeRes.json()) as { code: string };
    expect(badMimeBody.code).toBe("UNSUPPORTED_FILE_TYPE");
  });

  it("returns 422 on invalid /api/import/commit payloads (AC-15)", async () => {
    requirePortfolioPrincipalMock.mockResolvedValue({
      tenantUserId: "11111111-1111-4111-8111-111111111111",
      actorUserId: "11111111-1111-4111-8111-111111111111",
      actorEmail: "user@example.com",
      actorRole: "USER",
      isImpersonated: false,
      consentId: null,
      targetEmail: null,
      impersonationExpiresAt: null,
    });

    const res = await importCommitRoute(
      new Request("http://localhost/api/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preset: "UNIVERSAL_CSV", filename: "x.csv", rows: [] }),
      }),
    );
    expect(res.status).toBe(422);
  });

  it("rejects > 10 MB payload (413) and > 5000 rows array (422) BEFORE calling ImportCommitInputSchema.safeParse (GHSA-mrhx-c7xc-m3w5)", async () => {
    requirePortfolioPrincipalMock.mockResolvedValue({
      tenantUserId: "11111111-1111-4111-8111-111111111111",
      actorUserId: "11111111-1111-4111-8111-111111111111",
      actorEmail: "user@example.com",
      actorRole: "USER",
      isImpersonated: false,
      consentId: null,
      targetEmail: null,
      impersonationExpiresAt: null,
    });

    const safeParseSpy = vi.spyOn(ImportCommitInputSchema, "safeParse");

    // 1. Oversized Content-Length / body (> 10 MB) -> 413 before JSON.parse / Zod
    const oversizedBody = "x".repeat(10 * 1024 * 1024 + 32);
    const largeRes = await importCommitRoute(
      new Request("http://localhost/api/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: oversizedBody,
      }),
    );
    expect(largeRes.status).toBe(413);
    expect(safeParseSpy).not.toHaveBeenCalled();

    // 2. Array with 5001 malformed items -> 422 fast-fail before Zod safeParse
    const oversizedRows = Array.from({ length: 5001 }, () => ({ bad: true }));
    const tooManyRowsRes = await importCommitRoute(
      new Request("http://localhost/api/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preset: "UNIVERSAL_CSV",
          filename: "huge.csv",
          rows: oversizedRows,
        }),
      }),
    );
    expect(tooManyRowsRes.status).toBe(422);
    expect(safeParseSpy).not.toHaveBeenCalled();
    safeParseSpy.mockRestore();
  });

  it("unifies manual and import dedupHash, ignores tampered client dedupHash, and clamps PLN fxRateToPln (DEF-2)", async () => {
    const userId = randomUUID();
    const instId = randomUUID();
    const accountId = randomUUID();
    const batchId = randomUUID();
    const executedAt = "2026-06-18T11:02:00.000Z";

    const manualHash = computeManualDedupHash({
      accountName: "mBank IKE",
      executedAt,
      type: "BUY",
      ticker: "CDR.WA",
      mic: "XWAR",
      quantity: "5",
      unitPrice: "174.2",
      currency: "PLN",
      fee: "4.9",
      splitRatio: null,
    });

    const insertedPayloads: Array<Record<string, unknown>> = [];
    const existingRows: Array<Record<string, unknown>> = [];

    const mockTx = {
      execute: vi.fn(async () => ({ rows: [] })),
      select: vi.fn(() => ({
        from: vi.fn((table: unknown) => {
          if (table === schema.instruments) {
            return {
              where: vi.fn(async () => [{ id: instId, ticker: "CDR.WA" }]),
              then: (resolve: (val: unknown) => void) =>
                resolve([
                  {
                    id: instId,
                    isin: null,
                    ticker: "CDR.WA",
                    mic: "XWAR",
                    currency: "PLN",
                  },
                ]),
            };
          }
          if (table === schema.brokerAccounts) {
            return {
              where: vi.fn(async () => [{ id: accountId, normalizedName: "mbank ike" }]),
            };
          }
          return {
            innerJoin: vi.fn(() => ({
              innerJoin: vi.fn(() => ({
                where: vi.fn(async () => existingRows),
              })),
            })),
            where: vi.fn(async () => existingRows),
          };
        }),
      })),
      insert: vi.fn((table: unknown) => ({
        values: vi.fn((vals: unknown) => {
          if (table === schema.brokerAccounts) {
            return { onConflictDoNothing: vi.fn(async () => []) };
          }
          if (table === schema.importBatches) {
            return { returning: vi.fn(async () => [{ id: batchId }]) };
          }
          if (table === schema.transactions) {
            const rows = Array.isArray(vals) ? vals : [vals];
            insertedPayloads.push(...(rows as Array<Record<string, unknown>>));
            return {
              onConflictDoNothing: vi.fn(() => ({
                returning: vi.fn(async () =>
                  rows.map((_, i) => ({ id: `tx-${i}` })),
                ),
              })),
            };
          }
          return {};
        }),
      })),
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(async () => []),
        })),
      })),
    };

    const mockDb = {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
    } as unknown as Parameters<typeof previewImportForUser>[2] extends { executor?: infer E }
      ? NonNullable<E>
      : never;

    const csvContent = [
      "executed_at,account_name,type,isin,ticker,mic,quantity,unit_price,currency,fx_rate_to_pln,fx_source,fee,split_ratio,notes",
      `${executedAt},mBank IKE,BUY,,CDR.WA,XWAR,5,174.2,PLN,1,IDENTITY_PLN,4.9,,Test`,
    ].join("\n");

    const preview = await previewImportForUser(
      userId,
      {
        preset: "UNIVERSAL_CSV",
        filename: "test.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csvContent, "utf8"),
      },
      { executor: mockDb },
    );

    expect(preview.rows[0]?.dedupHash).toBe(manualHash);

    // Tamper client dedupHash and PLN fxRateToPln on commit
    const commitRes = await commitImportForUser(
      userId,
      {
        preset: "UNIVERSAL_CSV",
        filename: "test.csv",
        rows: [
          {
            lineNumber: 2,
            accountName: "mBank IKE",
            executedAt,
            type: "BUY",
            instrumentId: instId,
            quantity: "5",
            unitPrice: "174.2",
            currency: "PLN",
            fxRateToPln: "9.99999999",
            fxSource: "MANUAL",
            fee: "4.9",
            dedupHash: "tampered-client-hash-0000000000000000",
          },
        ],
      },
      { executor: mockDb },
    );

    expect(commitRes.insertedRows).toBe(1);
    expect(insertedPayloads).toHaveLength(1);
    expect(insertedPayloads[0]?.dedupHash).toBe(manualHash);
    expect(insertedPayloads[0]?.fxRateToPln).toBe("1.00000000");
    expect(insertedPayloads[0]?.fxSource).toBe("IDENTITY_PLN");

    // Now simulate existing manual transaction with manualHash: second commit with tampered hash must deduplicate
    existingRows.push({
      id: randomUUID(),
      accountId,
      accountName: "mBank IKE",
      instrumentId: instId,
      ticker: "CDR.WA",
      type: "BUY",
      executedAt: new Date(executedAt),
      createdAt: new Date(executedAt),
      quantity: "5.00000000",
      unitPrice: "174.20000000",
      currency: "PLN",
      fxRateToPln: "1.00000000",
      fee: "4.90000000",
      splitRatio: null,
      dedupHash: manualHash,
    });

    const dupCommitRes = await commitImportForUser(
      userId,
      {
        preset: "UNIVERSAL_CSV",
        filename: "test.csv",
        rows: [
          {
            lineNumber: 2,
            accountName: "mBank IKE",
            executedAt,
            type: "BUY",
            instrumentId: instId,
            quantity: "5",
            unitPrice: "174.2",
            currency: "PLN",
            fxRateToPln: "1.00000000",
            fxSource: "IDENTITY_PLN",
            fee: "4.9",
            dedupHash: "another-tampered-hash-111111111111111",
          },
        ],
      },
      { executor: mockDb },
    );

    expect(dupCommitRes.insertedRows).toBe(0);
    expect(dupCommitRes.duplicateRows).toBe(1);
  });
});

describePg("PostgreSQL RLS Import/Export Round-Trip & Concurrent Deduplication (AC-12, AC-14, AC-16)", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let runtimeDb: ReturnType<typeof drizzle<typeof schema>>;
  let userAId: string;
  let userBId: string;
  let instAaplId: string;
  let instCdrId: string;
  const suffix = randomUUID().replace(/-/g, "").slice(0, 8);

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: adminConnectionString, max: 2 });
    const migratorDb = drizzle(adminPool, { schema });
    await migrate(migratorDb, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });

    runtimePool = new Pool({ connectionString: runtimeConnectionString, max: 4 });
    runtimeDb = drizzle(runtimePool, { schema });

    userAId = randomUUID();
    userBId = randomUUID();
    instAaplId = randomUUID();
    instCdrId = randomUUID();

    await adminPool.query(
      `INSERT INTO auth_users (id, email, name, email_verified, role, status, plan_tier, two_factor_enabled)
       VALUES ($1, $2, 'Import User A', true, 'USER', 'ACTIVE', 'FREE', false),
              ($3, $4, 'Import User B', true, 'USER', 'ACTIVE', 'FREE', false)`,
      [
        userAId,
        `imp-a-${suffix}@example.com`,
        userBId,
        `imp-b-${suffix}@example.com`,
      ],
    );

    await adminPool.query(
      `INSERT INTO instruments (id, isin, ticker, mic, name, asset_class, listing_country, exposure_region, currency, is_active)
       VALUES ($1, $2, $3, 'XNAS', 'Apple Inc.', 'Stocks', 'US', 'United States', 'USD', true),
              ($4, $5, $6, 'XWAR', 'CD PROJEKT S.A.', 'Stocks', 'PL', 'Poland', 'PLN', true)`,
      [
        instAaplId,
        `US037833${suffix.slice(0, 4)}`,
        `AAPL_${suffix}`,
        instCdrId,
        `PLOPTTC${suffix.slice(0, 5)}`,
        `CDR_${suffix}`,
      ],
    );

    await adminPool.query(
      `INSERT INTO fx_rates (currency_pair, rate_date, rate, source)
       VALUES ('USD/PLN', '2026-06-12', '4.00000000', 'NBP_TABLE_A')
       ON CONFLICT (currency_pair, rate_date) DO NOTHING`,
    );
  });

  afterAll(async () => {
    if (adminPool && userAId && userBId) {
      await adminPool
        .query("DELETE FROM transactions WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM import_batches WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM broker_accounts WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM instruments WHERE id IN ($1, $2)", [instAaplId, instCdrId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM auth_users WHERE id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
    }
    if (runtimePool) await runtimePool.end();
    if (adminPool) await adminPool.end();
  });

  it("handles overlapping import deduplication, concurrent batch race safety, and clean User B export->import round-trip (AC-12, AC-14, AC-16)", async () => {
    const initialCsv = [
      "executed_at,account_name,type,isin,ticker,mic,quantity,unit_price,currency,fx_rate_to_pln,fx_source,fee,split_ratio,notes",
      `2026-06-15T10:00:00.000Z,XTB,BUY,,AAPL_${suffix},XNAS,10.00000000,100.00000000,USD,4.00000000,NBP_TABLE_A,1.00000000,,=HYPERLINK("http://evil.example";"click")`,
      `2026-06-18T11:00:00.000Z,XTB,SELL,,AAPL_${suffix},XNAS,4.00000000,115.00000000,USD,4.00000000,NBP_TABLE_A,0.50000000,,Partial take profit`,
      `2026-06-20T12:00:00.000Z,XTB,DIVIDEND,,AAPL_${suffix},XNAS,6.00000000,0.25000000,USD,4.00000000,NBP_TABLE_A,0.00000000,,Dividend`,
      `2026-06-20T12:00:05.000Z,XTB,WHT,,AAPL_${suffix},XNAS,1.00000000,0.22500000,USD,4.00000000,NBP_TABLE_A,0.00000000,,+cmd WHT`,
      `2026-06-22T09:00:00.000Z,mBank,FEE,,CDR_${suffix},XWAR,0.00000000,0.00000000,PLN,1.00000000,IDENTITY_PLN,9.99000000,,-cmd fee`,
      `2026-06-25T00:00:00.000Z,XTB,SPLIT,,AAPL_${suffix},XNAS,0.00000000,0.00000000,USD,4.00000000,MANUAL,0.00000000,4.00000000,@SUM split`,
    ].join("\n");

    const preview1 = await previewImportForUser(
      userAId,
      {
        preset: "UNIVERSAL_CSV",
        filename: "initial.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(initialCsv, "utf8"),
      },
      { executor: runtimeDb },
    );

    expect(preview1.summary).toEqual({
      totalRows: 6,
      newCount: 6,
      duplicateCount: 0,
      errorCount: 0,
    });

    const commitRows = preview1.rows
      .filter((r) => r.status === "NEW" && r.instrumentId)
      .map((r) => ({
        lineNumber: r.lineNumber,
        accountName: r.accountName,
        executedAt: r.executedAt,
        type: r.type,
        instrumentId: r.instrumentId!,
        quantity: r.quantity,
        unitPrice: r.unitPrice,
        currency: r.currency,
        fxRateToPln: r.resolvedFxRateToPln ?? "1.00000000",
        fxSource: r.resolvedFxSource ?? "MANUAL",
        fee: r.fee,
        splitRatio: r.splitRatio,
        notes: r.notes,
        dedupHash: r.dedupHash,
      }));

    // Concurrent commit race: both commit same 6 rows simultaneously (AC-14)
    const [raceA, raceB] = await Promise.allSettled([
      commitImportForUser(
        userAId,
        { preset: "UNIVERSAL_CSV", filename: "initial.csv", rows: commitRows },
        { executor: runtimeDb },
      ),
      commitImportForUser(
        userAId,
        { preset: "UNIVERSAL_CSV", filename: "initial.csv", rows: commitRows },
        { executor: runtimeDb },
      ),
    ]);

    expect(raceA.status).toBe("fulfilled");
    expect(raceB.status).toBe("fulfilled");
    if (raceA.status === "fulfilled" && raceB.status === "fulfilled") {
      expect(raceA.value.insertedRows + raceB.value.insertedRows).toBe(6);
    }

    // Overlapping re-import with 1 new row + 6 existing rows
    const overlappingCsv = [
      initialCsv,
      `2026-07-10T10:00:00.000Z,XTB,BUY,,CDR_${suffix},XWAR,5.00000000,150.00000000,PLN,1.00000000,IDENTITY_PLN,0.00000000,,Net new row`,
    ].join("\n");

    const overlapPreview = await previewImportForUser(
      userAId,
      {
        preset: "UNIVERSAL_CSV",
        filename: "overlap.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(overlappingCsv, "utf8"),
      },
      { executor: runtimeDb },
    );

    expect(overlapPreview.summary).toEqual({
      totalRows: 7,
      newCount: 1,
      duplicateCount: 6,
      errorCount: 0,
    });

    // Export User A to Universal CSV (AC-12, AC-16)
    const exportedCsv = await exportTransactionsToUniversalCsv(userAId, {
      executor: runtimeDb,
    });
    expect(exportedCsv).toContain("'=HYPERLINK(");
    expect(exportedCsv).toContain("'+cmd WHT");
    expect(exportedCsv).toContain("'-cmd fee");
    expect(exportedCsv).toContain("'@SUM split");

    // User B has empty workspace; export for User B is header-only (tenant isolation)
    const userBEmptyExport = await exportTransactionsToUniversalCsv(userBId, {
      executor: runtimeDb,
    });
    expect(userBEmptyExport.trim().split(/\r?\n/)).toHaveLength(1);

    // Import User A's exported CSV into User B's clean workspace (AC-12)
    const userBPreview = await previewImportForUser(
      userBId,
      {
        preset: "UNIVERSAL_CSV",
        filename: "roundtrip.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(exportedCsv, "utf8"),
      },
      { executor: runtimeDb },
    );

    expect(userBPreview.summary.newCount).toBe(6);
    expect(userBPreview.summary.errorCount).toBe(0);

    const userBCommit = await commitImportForUser(
      userBId,
      {
        preset: "UNIVERSAL_CSV",
        filename: "roundtrip.csv",
        rows: userBPreview.rows.map((r) => ({
          lineNumber: r.lineNumber,
          accountName: r.accountName,
          executedAt: r.executedAt,
          type: r.type,
          instrumentId: r.instrumentId!,
          quantity: r.quantity,
          unitPrice: r.unitPrice,
          currency: r.currency,
          fxRateToPln: r.resolvedFxRateToPln!,
          fxSource: r.resolvedFxSource!,
          fee: r.fee,
          splitRatio: r.splitRatio,
          notes: r.notes,
          dedupHash: r.dedupHash,
        })),
      },
      { executor: runtimeDb },
    );
    expect(userBCommit.insertedRows).toBe(6);

    const userBRows = await withTenantTransactionOn(runtimeDb, userBId, (tx) =>
      tx
        .select({ notes: schema.transactions.notes, type: schema.transactions.type })
        .from(schema.transactions)
        .where(eq(schema.transactions.userId, userBId)),
    );
    expect(userBRows).toHaveLength(6);
    expect(userBRows.some((r) => r.notes === '=HYPERLINK("http://evil.example";"click")')).toBe(
      true,
    );
  });
});
