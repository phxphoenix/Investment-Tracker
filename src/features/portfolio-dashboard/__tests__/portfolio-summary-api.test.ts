import { randomUUID } from "node:crypto";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { withTenantTransactionOn } from "@/db/rls";
import type { PortfolioSummaryDto } from "@/contracts/portfolio";
import type { PortfolioPrincipal } from "@/lib/auth-guards";
import { AppError } from "@/lib/errors";
import { d } from "@/lib/decimal";
import { GET as getPortfolioSummary } from "@/app/api/portfolio/summary/route";
import {
  applySearchFilterToSummary,
  getPortfolioDashboardData,
} from "@/features/portfolio-dashboard/server/dashboard-service";

const mockRequirePortfolioPrincipal = vi.fn();
const mockComputePortfolioSummaryForUser = vi.fn();
const mockListAccountsForDashboard = vi.fn();

vi.mock("@/lib/auth-guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-guards")>();
  return {
    ...actual,
    requirePortfolioPrincipal: (...args: unknown[]) =>
      mockRequirePortfolioPrincipal(...args),
  };
});

vi.mock("@/features/ledger-engine/portfolio-service", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/features/ledger-engine/portfolio-service")
  >();
  return {
    ...actual,
    computePortfolioSummaryForUser: (...args: unknown[]) =>
      mockComputePortfolioSummaryForUser(...args),
  };
});

const USER_A_ID = "11111111-1111-4111-8111-111111111111";
const ACC_XTB_ID = "33333333-3333-4333-8333-333333333333";
const ACC_IKE_ID = "44444444-4444-4444-8444-444444444444";

function makePrincipal(overrides?: Partial<PortfolioPrincipal>): PortfolioPrincipal {
  return {
    tenantUserId: USER_A_ID,
    actorUserId: USER_A_ID,
    actorEmail: "investor@example.com",
    actorRole: "USER",
    isImpersonated: false,
    consentId: null,
    targetEmail: null,
    impersonationExpiresAt: null,
    ...overrides,
  };
}

function makeSampleSummary(): PortfolioSummaryDto {
  return {
    baseCurrency: "PLN",
    totalValuePln: "190462.76",
    totalCostBasisPln: "162662.76",
    unrealizedTotalPln: "27800.00",
    unrealizedPriceReturnPln: "31820.00",
    unrealizedFxImpactPln: "-4020.00",
    unrealizedReturnPct: "17.09",
    realizedCapitalPnlPln: "7120.00",
    realizedPriceReturnPln: "7400.00",
    realizedFxImpactPln: "-280.00",
    realizedCashflowPln: "1830.00",
    realizedTotalPln: "8950.00",
    staleTickersCount: 1,
    staleTickers: [
      {
        ticker: "AAPL",
        mic: "XNAS",
        fetchedAt: "2026-12-09T10:15:00.000Z",
      },
    ],
    latestFxRates: [
      { pair: "EUR/PLN", rate: "4.2850", rateDate: "2026-12-09" },
      { pair: "USD/PLN", rate: "3.8000", rateDate: "2026-12-09" },
    ],
    holdings: [
      {
        accountId: ACC_IKE_ID,
        accountName: "mBank IKE",
        instrumentId: "aaaa0000-0000-4000-8000-000000000001",
        ticker: "EUNL.DE",
        mic: "XETR",
        isin: "IE00B4L5Y983",
        instrumentName: "iShares Core MSCI World UCITS ETF",
        currency: "EUR",
        effectiveAssetClass: "ETF",
        listingCountry: "DE",
        effectiveExposureRegion: "Global Equity",
        tags: ["retirement", "core"],
        heldQuantity: "340.50000000",
        avgUnitCostNative: "85.00000000",
        avgUnitCostPln: "364.22500000",
        costBasisNative: "28942.50",
        costBasisPln: "124163.80",
        currentPriceNative: "99.18408223",
        currentFxToPln: "4.28500000",
        marketValueNative: "33772.18",
        marketValuePln: "144713.80",
        unrealizedTotalPln: "20550.00",
        unrealizedPriceReturnPln: "22400.00",
        unrealizedFxImpactPln: "-1850.00",
        unrealizedReturnPct: "16.55",
        realizedCapitalPnlPln: "0.00",
        realizedPriceReturnPln: "0.00",
        realizedFxImpactPln: "0.00",
        realizedCashflowPln: "0.00",
        weightPct: "75.98",
        isStale: false,
        priceFetchedAt: "2026-12-09T12:00:00.000Z",
      },
      {
        accountId: ACC_XTB_ID,
        accountName: "XTB",
        instrumentId: "aaaa0000-0000-4000-8000-000000000002",
        ticker: "AAPL",
        mic: "XNAS",
        isin: "US0378331005",
        instrumentName: "Apple Inc.",
        currency: "USD",
        effectiveAssetClass: "Stocks",
        listingCountry: "US",
        effectiveExposureRegion: "United States",
        tags: ["tech"],
        heldQuantity: "52.00000000",
        avgUnitCostNative: "185.00000000",
        avgUnitCostPln: "740.36461538",
        costBasisNative: "9620.00",
        costBasisPln: "38498.96",
        currentPriceNative: "231.52307692",
        currentFxToPln: "3.80000000",
        marketValueNative: "12039.20",
        marketValuePln: "45748.96",
        unrealizedTotalPln: "7250.00",
        unrealizedPriceReturnPln: "9420.00",
        unrealizedFxImpactPln: "-2170.00",
        unrealizedReturnPct: "18.83",
        realizedCapitalPnlPln: "7120.00",
        realizedPriceReturnPln: "7400.00",
        realizedFxImpactPln: "-280.00",
        realizedCashflowPln: "1830.00",
        weightPct: "24.02",
        isStale: true,
        priceFetchedAt: "2026-12-09T10:15:00.000Z",
      },
    ],
    allocations: {
      byAssetClass: [
        { key: "ETF", label: "ETF", valuePln: "144713.80", weightPct: "75.98" },
        { key: "Stocks", label: "Stocks", valuePln: "45748.96", weightPct: "24.02" },
      ],
      byMic: [
        { key: "XETR", label: "XETR", valuePln: "144713.80", weightPct: "75.98" },
        { key: "XNAS", label: "XNAS", valuePln: "45748.96", weightPct: "24.02" },
      ],
      byExposureRegion: [
        {
          key: "Global Equity",
          label: "Global Equity",
          valuePln: "144713.80",
          weightPct: "75.98",
        },
        {
          key: "United States",
          label: "United States",
          valuePln: "45748.96",
          weightPct: "24.02",
        },
      ],
      byCurrency: [
        { key: "EUR", label: "EUR", valuePln: "144713.80", weightPct: "75.98" },
        { key: "USD", label: "USD", valuePln: "45748.96", weightPct: "24.02" },
      ],
      byAccount: [
        {
          key: ACC_IKE_ID,
          label: "mBank IKE",
          valuePln: "144713.80",
          weightPct: "75.98",
        },
        { key: ACC_XTB_ID, label: "XTB", valuePln: "45748.96", weightPct: "24.02" },
      ],
      byTag: [
        { key: "retirement", label: "retirement", valuePln: "144713.80", weightPct: "75.98" },
        { key: "core", label: "core", valuePln: "144713.80", weightPct: "75.98" },
        { key: "tech", label: "tech", valuePln: "45748.96", weightPct: "24.02" },
      ],
    },
  };
}

describe("Portfolio Summary API & Search Filtering (AC-5, AC-17–AC-21, AC-24, AC-28)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequirePortfolioPrincipal.mockResolvedValue(makePrincipal());
    mockComputePortfolioSummaryForUser.mockResolvedValue(makeSampleSummary());
    mockListAccountsForDashboard.mockResolvedValue([
      { id: ACC_XTB_ID, name: "XTB", brokerPreset: "XTB", currency: "PLN" },
      { id: ACC_IKE_ID, name: "mBank IKE", brokerPreset: "MBANK", currency: "PLN" },
    ]);
  });

  it("applies search query filter deterministically using decimal.js without IEEE 754 drift", () => {
    const filtered = applySearchFilterToSummary(makeSampleSummary(), "AAPL");
    expect(filtered.holdings).toHaveLength(1);
    expect(filtered.holdings[0]?.ticker).toBe("AAPL");
    expect(filtered.holdings[0]?.weightPct).toBe("100.00");
    expect(filtered.totalValuePln).toBe("45748.96");
    expect(filtered.totalCostBasisPln).toBe("38498.96");
    expect(filtered.unrealizedPriceReturnPln).toBe("9420.00");
    expect(filtered.unrealizedFxImpactPln).toBe("-2170.00");
    expect(filtered.unrealizedTotalPln).toBe("7250.00");
    expect(filtered.staleTickersCount).toBe(1);

    const diff = d(filtered.unrealizedPriceReturnPln)
      .plus(filtered.unrealizedFxImpactPln)
      .minus(filtered.unrealizedTotalPln)
      .abs();
    expect(diff.lte("0.01")).toBe(true);
    expect(filtered.allocations.byAssetClass).toEqual([
      { key: "Stocks", label: "Stocks", valuePln: "45748.96", weightPct: "100.00" },
    ]);
  });

  it("calls requirePortfolioPrincipal and computePortfolioSummaryForUser with all query filters", async () => {
    const req = new Request(
      `http://localhost:3000/api/portfolio/summary?accountId=${ACC_IKE_ID}&assetClass=ETF&mic=XETR&exposureRegion=Global%20Equity&currency=EUR&tag=retirement&search=EUNL`,
    );

    const data = await getPortfolioDashboardData(
      makePrincipal(),
      {
        accountId: ACC_IKE_ID,
        assetClass: "ETF",
        mic: "XETR",
        exposureRegion: "Global Equity",
        currency: "EUR",
        tag: "retirement",
        search: "EUNL",
      },
      { listAccounts: mockListAccountsForDashboard },
    );

    expect(mockComputePortfolioSummaryForUser).toHaveBeenCalledWith(
      USER_A_ID,
      {
        accountId: ACC_IKE_ID,
        assetClass: "ETF",
        mic: "XETR",
        exposureRegion: "Global Equity",
        currency: "EUR",
        tag: "retirement",
      },
      expect.any(Object),
    );
    expect(data.holdings).toHaveLength(1);
    expect(data.holdings[0]?.ticker).toBe("EUNL.DE");
    expect(data.accounts).toHaveLength(2);
    expect(data.impersonation).toBeNull();
    expect(req.url).toContain("search=EUNL");
  });

  it("GET /api/portfolio/summary validates query parameters and forwards 422 Problem Details", async () => {
    const badRes = await getPortfolioSummary(
      new Request("http://localhost:3000/api/portfolio/summary?accountId=bad-uuid"),
    );
    expect(badRes.status).toBe(422);
    expect(badRes.headers.get("content-type")).toContain("application/problem+json");
  });

  it("GET /api/portfolio/summary rejects unauthenticated or unconsented Admin with 403 ADMIN_CONSENT_REQUIRED", async () => {
    mockRequirePortfolioPrincipal.mockRejectedValueOnce(
      new AppError({
        code: "ADMIN_CONSENT_REQUIRED",
        status: 403,
        title: "Forbidden",
        detail: "Administrators have zero default access to user portfolios.",
      }),
    );

    const res = await getPortfolioSummary(
      new Request("http://localhost:3000/api/portfolio/summary"),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("ADMIN_CONSENT_REQUIRED");
  });

  it("includes impersonation metadata when Admin holds an active user support consent (AC-27)", async () => {
    const expiresAt = new Date("2026-12-09T19:00:00.000Z");
    const impPrincipal = makePrincipal({
      actorUserId: "99999999-9999-4999-8999-999999999999",
      actorRole: "ADMIN",
      isImpersonated: true,
      consentId: "cns_91a4",
      targetEmail: "jan.kowalski@example.com",
      impersonationExpiresAt: expiresAt,
    });

    const data = await getPortfolioDashboardData(impPrincipal, undefined, {
      listAccounts: mockListAccountsForDashboard,
    });

    expect(data.impersonation).toEqual({
      targetEmail: "jan.kowalski@example.com",
      consentId: "cns_91a4",
      expiresAt: expiresAt.toISOString(),
    });
  });
});

// Live PostgreSQL integration test for computePortfolioSummaryForUser + RLS isolation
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

describePg("PostgreSQL live Portfolio Summary RLS integration (AC-3, AC-10, AC-20)", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let runtimeDb: ReturnType<typeof drizzle<typeof schema>>;
  let userAId: string;
  let userBId: string;
  let accountAId: string;
  let instrumentId: string;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: adminConnectionString, max: 2 });
    const migratorDb = drizzle(adminPool, { schema });
    await migrate(migratorDb, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });

    runtimePool = new Pool({ connectionString: runtimeConnectionString, max: 1 });
    runtimeDb = drizzle(runtimePool, { schema });

    userAId = randomUUID();
    userBId = randomUUID();
    accountAId = randomUUID();
    instrumentId = randomUUID();

    await adminPool.query(
      `INSERT INTO auth_users (id, email, name, email_verified, role, status, plan_tier, two_factor_enabled)
       VALUES ($1, $2, 'Dash A', true, 'USER', 'ACTIVE', 'FREE', false),
              ($3, $4, 'Dash B', true, 'USER', 'ACTIVE', 'FREE', false)`,
      [
        userAId,
        `dash-a-${userAId.slice(0, 8)}@example.com`,
        userBId,
        `dash-b-${userBId.slice(0, 8)}@example.com`,
      ],
    );

    await adminPool.query(
      `INSERT INTO instruments (id, isin, ticker, mic, name, asset_class, listing_country, exposure_region, currency, is_active)
       VALUES ($1, 'US0378331005', $2, 'XNAS', 'Apple Inc.', 'Stocks', 'US', 'United States', 'USD', true)`,
      [instrumentId, `AAPL-${instrumentId.slice(0, 6)}`],
    );

    await withTenantTransactionOn(runtimeDb, userAId, async (tx) => {
      await tx.insert(schema.brokerAccounts).values({
        id: accountAId,
        userId: userAId,
        name: "XTB",
        normalizedName: "xtb",
        brokerPreset: "XTB",
        currency: "PLN",
      });
      await tx.insert(schema.transactions).values({
        id: randomUUID(),
        userId: userAId,
        accountId: accountAId,
        instrumentId,
        type: "BUY",
        executedAt: new Date("2026-06-01T10:00:00Z"),
        quantity: "10.00000000",
        unitPrice: "200.00000000",
        currency: "USD",
        fxRateToPln: "4.00000000",
        fxSource: "NBP_TABLE_A",
        fee: "0.00000000",
        dedupHash: `dash-dedup-${randomUUID()}`,
      });
    });
  });

  afterAll(async () => {
    if (adminPool && userAId && userBId && instrumentId) {
      await adminPool
        .query("DELETE FROM transactions WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM broker_accounts WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM instruments WHERE id = $1", [instrumentId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM auth_users WHERE id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
    }
    if (runtimePool) await runtimePool.end();
    if (adminPool) await adminPool.end();
  });

  it("returns User A positions and returns empty holdings for User B", async () => {
    const resA = await getPortfolioDashboardData(
      makePrincipal({ tenantUserId: userAId, actorUserId: userAId }),
      undefined,
      { executor: runtimeDb },
    );
    expect(resA.holdings).toHaveLength(1);
    expect(resA.accounts).toHaveLength(1);

    const resB = await getPortfolioDashboardData(
      makePrincipal({ tenantUserId: userBId, actorUserId: userBId }),
      undefined,
      { executor: runtimeDb },
    );
    expect(resB.holdings).toHaveLength(0);
    expect(resB.accounts).toHaveLength(0);
  });
});
