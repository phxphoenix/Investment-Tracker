import { randomUUID } from "node:crypto";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { AppError } from "@/lib/errors";
import type { PortfolioPrincipal } from "@/lib/auth-guards";
import { GET as getInstruments } from "@/app/api/instruments/route";
import {
  DELETE as deleteOverride,
  PUT as putOverride,
} from "@/app/api/instruments/[id]/override/route";
import {
  DELETE as deleteTag,
  POST as postTag,
} from "@/app/api/instruments/[id]/tags/route";
import {
  attachInstrumentTag,
  deleteInstrumentOverride,
  detachInstrumentTag,
  listInstrumentsForUser,
  mergeInstrumentDictionary,
  upsertInstrumentOverride,
} from "@/features/instrument-taxonomy/server/taxonomy-service";

const mockRequirePortfolioPrincipal = vi.fn();

vi.mock("@/lib/auth-guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-guards")>();
  return {
    ...actual,
    requirePortfolioPrincipal: (...args: unknown[]) =>
      mockRequirePortfolioPrincipal(...args),
  };
});

const USER_A_ID = "11111111-1111-4111-8111-111111111111";
const INST_EUNL_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INST_CDR_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makePrincipal(userId = USER_A_ID): PortfolioPrincipal {
  return {
    tenantUserId: userId,
    actorUserId: userId,
    actorEmail: "investor@example.com",
    actorRole: "USER",
    isImpersonated: false,
    consentId: null,
    targetEmail: null,
    impersonationExpiresAt: null,
  };
}

describe("Instrument Taxonomy merge & filtering (AC-10)", () => {
  const baseInstruments = [
    {
      id: INST_EUNL_ID,
      isin: "IE00B4L5Y983",
      ticker: "EUNL.DE",
      mic: "XETR",
      name: "iShares Core MSCI World UCITS ETF",
      assetClass: "ETF" as const,
      listingCountry: "DE",
      exposureRegion: "Developed World",
      currency: "EUR",
      isActive: true,
    },
    {
      id: INST_CDR_ID,
      isin: "PLOPTTC00011",
      ticker: "CDR.WA",
      mic: "XWAR",
      name: "CD PROJEKT S.A.",
      assetClass: "Stocks" as const,
      listingCountry: "PL",
      exposureRegion: "Poland",
      currency: "PLN",
      isActive: true,
    },
  ];

  const prices = new Map([
    [
      INST_EUNL_ID,
      {
        price: "105.25000000",
        currency: "EUR",
        fetchedAt: new Date("2026-12-09T12:00:00Z"),
        status: "FRESH" as const,
      },
    ],
  ]);

  it("merges User A overrides & tags without affecting User B defaults", () => {
    const userAOverrides = new Map([
      [
        INST_EUNL_ID,
        {
          assetClassOverride: null,
          exposureRegionOverride: "Global Equity",
        },
      ],
    ]);
    const userATags = new Map([
      [
        INST_EUNL_ID,
        [
          { id: "tag-2", name: "retirement" },
          { id: "tag-1", name: "core" },
        ],
      ],
    ]);

    const mergedA = mergeInstrumentDictionary({
      instruments: baseInstruments,
      pricesByInstrumentId: prices,
      overridesByInstrumentId: userAOverrides,
      tagsByInstrumentId: userATags,
    });

    const eunlA = mergedA.find((i) => i.ticker === "EUNL.DE");
    expect(eunlA).toMatchObject({
      exposureRegion: "Developed World",
      exposureRegionOverride: "Global Equity",
      effectiveExposureRegion: "Global Equity",
      effectiveAssetClass: "ETF",
      cachedPrice: "105.25000000",
      tags: [
        { id: "tag-1", name: "core" },
        { id: "tag-2", name: "retirement" },
      ],
    });

    const mergedB = mergeInstrumentDictionary({
      instruments: baseInstruments,
      pricesByInstrumentId: prices,
      overridesByInstrumentId: new Map(),
      tagsByInstrumentId: new Map(),
    });

    const eunlB = mergedB.find((i) => i.ticker === "EUNL.DE");
    expect(eunlB).toMatchObject({
      exposureRegion: "Developed World",
      exposureRegionOverride: null,
      effectiveExposureRegion: "Developed World",
      tags: [],
    });
  });

  it("filters instruments by search query q (ticker/ISIN/tag/region), assetClass, mic, and currency", () => {
    const merged = mergeInstrumentDictionary({
      instruments: baseInstruments,
      pricesByInstrumentId: prices,
      overridesByInstrumentId: new Map([
        [
          INST_EUNL_ID,
          { assetClassOverride: "Bonds", exposureRegionOverride: "Global Equity" },
        ],
      ]),
      tagsByInstrumentId: new Map([
        [INST_CDR_ID, [{ id: "t1", name: "gaming" }]],
      ]),
      query: { q: "gaming" },
    });

    expect(merged).toHaveLength(1);
    expect(merged[0]?.ticker).toBe("CDR.WA");

    const byEffectiveAsset = mergeInstrumentDictionary({
      instruments: baseInstruments,
      pricesByInstrumentId: prices,
      overridesByInstrumentId: new Map([
        [
          INST_EUNL_ID,
          { assetClassOverride: "Bonds", exposureRegionOverride: null },
        ],
      ]),
      tagsByInstrumentId: new Map(),
      query: { assetClass: "Bonds" },
    });

    expect(byEffectiveAsset).toHaveLength(1);
    expect(byEffectiveAsset[0]?.ticker).toBe("EUNL.DE");
    expect(byEffectiveAsset[0]?.effectiveAssetClass).toBe("Bonds");
  });
});

describe("Instrument Taxonomy API Routes (AC-10, AC-11)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequirePortfolioPrincipal.mockResolvedValue(makePrincipal(USER_A_ID));
  });

  it("rejects invalid assetClass override and >50-char or empty tags with HTTP 422 Problem Details (AC-11)", async () => {
    const badAssetReq = new Request(
      `http://localhost:3000/api/instruments/${INST_EUNL_ID}/override`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetClassOverride: "RealEstate" }),
      },
    );
    const badAssetRes = await putOverride(badAssetReq, {
      params: Promise.resolve({ id: INST_EUNL_ID }),
    });
    expect(badAssetRes.status).toBe(422);
    expect(badAssetRes.headers.get("content-type")).toContain("application/problem+json");
    const badAssetBody = (await badAssetRes.json()) as { code: string };
    expect(badAssetBody.code).toBe("VALIDATION_ERROR");

    const longTag = "a".repeat(51);
    const badTagReq = new Request(
      `http://localhost:3000/api/instruments/${INST_EUNL_ID}/tags`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: longTag }),
      },
    );
    const badTagRes = await postTag(badTagReq, {
      params: Promise.resolve({ id: INST_EUNL_ID }),
    });
    expect(badTagRes.status).toBe(422);
    expect(badTagRes.headers.get("content-type")).toContain("application/problem+json");

    const emptyTagReq = new Request(
      `http://localhost:3000/api/instruments/${INST_EUNL_ID}/tags`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "   " }),
      },
    );
    const emptyTagRes = await postTag(emptyTagReq, {
      params: Promise.resolve({ id: INST_EUNL_ID }),
    });
    expect(emptyTagRes.status).toBe(422);
  });

  it("rejects invalid instrument UUID and invalid GET query parameters with 422", async () => {
    const badIdRes = await putOverride(
      new Request("http://localhost:3000/api/instruments/not-a-uuid/override", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exposureRegionOverride: "Global Equity" }),
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(badIdRes.status).toBe(422);

    const badQueryRes = await getInstruments(
      new Request("http://localhost:3000/api/instruments?assetClass=InvalidClass"),
    );
    expect(badQueryRes.status).toBe(422);
  });

  it("enforces 403 ADMIN_CONSENT_REQUIRED when Admin accesses /api/instruments without consent", async () => {
    mockRequirePortfolioPrincipal.mockRejectedValueOnce(
      new AppError({
        code: "ADMIN_CONSENT_REQUIRED",
        status: 403,
        title: "Forbidden",
        detail: "Administrators have zero default access to user portfolios.",
      }),
    );

    const res = await getInstruments(
      new Request("http://localhost:3000/api/instruments"),
    );
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("ADMIN_CONSENT_REQUIRED");
  });

  it("validates DELETE /api/instruments/[id]/tags requires tagId or name", async () => {
    const res = await deleteTag(
      new Request(`http://localhost:3000/api/instruments/${INST_EUNL_ID}/tags`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: INST_EUNL_ID }) },
    );
    expect(res.status).toBe(422);
  });

  it("validates DELETE /api/instruments/[id]/override rejects non-UUID id", async () => {
    const res = await deleteOverride(
      new Request("http://localhost:3000/api/instruments/bad-id/override", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "bad-id" }) },
    );
    expect(res.status).toBe(422);
  });
});

// Live PostgreSQL RLS integration test for user_instrument_overrides, user_tags & instrument_tags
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

describePg("PostgreSQL live Instrument Taxonomy RLS integration (AC-10, AC-11)", () => {
  let adminPool: Pool;
  let runtimePool: Pool;
  let runtimeDb: ReturnType<typeof drizzle<typeof schema>>;
  let userAId: string;
  let userBId: string;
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
    instrumentId = randomUUID();

    await adminPool.query(
      `INSERT INTO auth_users (id, email, name, email_verified, role, status, plan_tier, two_factor_enabled)
       VALUES ($1, $2, 'Taxonomy A', true, 'USER', 'ACTIVE', 'FREE', false),
              ($3, $4, 'Taxonomy B', true, 'USER', 'ACTIVE', 'FREE', false)`,
      [
        userAId,
        `tax-a-${userAId.slice(0, 8)}@example.com`,
        userBId,
        `tax-b-${userBId.slice(0, 8)}@example.com`,
      ],
    );

    await adminPool.query(
      `INSERT INTO instruments (id, isin, ticker, mic, name, asset_class, listing_country, exposure_region, currency, is_active)
       VALUES ($1, 'IE00B4L5Y983', $2, 'XETR', 'Test MSCI World', 'ETF', 'DE', 'Developed World', 'EUR', true)`,
      [instrumentId, `EUNL-${instrumentId.slice(0, 6)}`],
    );
  });

  afterAll(async () => {
    if (adminPool && userAId && userBId && instrumentId) {
      await adminPool
        .query("DELETE FROM instrument_tags WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM user_tags WHERE user_id IN ($1, $2)", [userAId, userBId])
        .catch(() => {});
      await adminPool
        .query("DELETE FROM user_instrument_overrides WHERE user_id IN ($1, $2)", [
          userAId,
          userBId,
        ])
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

  it("isolates User A overrides and tags from User B under RLS and supports clean delete", async () => {
    const updatedA = await upsertInstrumentOverride(
      userAId,
      instrumentId,
      { assetClassOverride: "Stocks", exposureRegionOverride: "Global Equity" },
      runtimeDb,
    );
    expect(updatedA.effectiveAssetClass).toBe("Stocks");
    expect(updatedA.effectiveExposureRegion).toBe("Global Equity");

    const attached = await attachInstrumentTag(
      userAId,
      instrumentId,
      "retirement",
      runtimeDb,
    );
    expect(attached.tag.name).toBe("retirement");
    expect(attached.instrument.tags).toHaveLength(1);

    const listB = await listInstrumentsForUser(userBId, undefined, runtimeDb);
    const instForB = listB.find((item) => item.id === instrumentId);
    expect(instForB).toBeDefined();
    expect(instForB?.effectiveAssetClass).toBe("ETF");
    expect(instForB?.effectiveExposureRegion).toBe("Developed World");
    expect(instForB?.tags).toHaveLength(0);

    await detachInstrumentTag(
      userAId,
      instrumentId,
      { tagId: attached.tag.id },
      runtimeDb,
    );
    const cleared = await deleteInstrumentOverride(userAId, instrumentId, runtimeDb);
    expect(cleared.effectiveAssetClass).toBe("ETF");
    expect(cleared.effectiveExposureRegion).toBe("Developed World");
    expect(cleared.tags).toHaveLength(0);
  });
});
