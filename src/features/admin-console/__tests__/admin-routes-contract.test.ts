import { beforeEach, describe, expect, it, vi } from "vitest";
import { IMPERSONATION_COOKIE_NAME, type AdminPrincipal } from "@/lib/auth-guards";

const { mockRequireAdmin, mockService } = vi.hoisted(() => ({
  mockRequireAdmin: vi.fn(),
  mockService: {
    listAdminInstruments: vi.fn(),
    createAdminInstrument: vi.fn(),
    updateAdminInstrument: vi.fn(),
    recordCorporateSplit: vi.fn(),
    getMarketDataHealth: vi.fn(),
    triggerManualMarketSync: vi.fn(),
    listInvites: vi.fn(),
    createAdminInvite: vi.fn(),
    listAdminUsers: vi.fn(),
    updateAdminUser: vi.fn(),
    startAdminImpersonation: vi.fn(),
    stopAdminImpersonation: vi.fn(),
    listAdminAuditLogs: vi.fn(),
  },
}));

vi.mock("@/lib/auth-guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-guards")>();
  return {
    ...actual,
    requireAdmin: (...args: unknown[]) => mockRequireAdmin(...args),
  };
});

vi.mock("@/features/admin-console/server/admin-service", () => mockService);

import { GET as getAdminInstruments, POST as postAdminInstrument } from "@/app/api/admin/instruments/route";
import { PATCH as patchAdminInstrument } from "@/app/api/admin/instruments/[id]/route";
import { POST as postCorporateSplit } from "@/app/api/admin/instruments/[id]/corporate-split/route";
import { GET as getDataHealth } from "@/app/api/admin/data-health/route";
import { POST as postDataHealthSync } from "@/app/api/admin/data-health/sync/route";
import { GET as getAdminInvites, POST as postAdminInvite } from "@/app/api/admin/invites/route";
import { GET as getAdminUsers } from "@/app/api/admin/users/route";
import { PATCH as patchAdminUser } from "@/app/api/admin/users/[id]/route";
import { POST as postImpersonationStart } from "@/app/api/admin/impersonation/start/route";
import { POST as postImpersonationStop } from "@/app/api/admin/impersonation/stop/route";
import { GET as getAdminAuditLogs } from "@/app/api/admin/audit-logs/route";

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const INST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const adminPrincipal: AdminPrincipal = {
  adminId: ADMIN_ID,
  email: "admin@example.com",
  name: "Admin",
  sessionId: "33333333-3333-4333-8333-333333333333",
  ipHash: "c".repeat(64),
};

describe("Admin Route Handlers HTTP Contracts (Headers, Statuses, Cookie Flags)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAdmin.mockResolvedValue(adminPrincipal);
  });

  it("handles Global Instruments CRUD & Corporate Split routes with 200/201 and X-Request-Id", async () => {
    mockService.listAdminInstruments.mockResolvedValue([]);
    mockService.createAdminInstrument.mockResolvedValue({ id: INST_ID, ticker: "NVDA" });
    mockService.updateAdminInstrument.mockResolvedValue({ id: INST_ID, exposureRegion: "Global" });
    mockService.recordCorporateSplit.mockResolvedValue({ id: "split-1", actionType: "SPLIT" });

    const listRes = await getAdminInstruments(
      new Request("http://localhost/api/admin/instruments?q=NVDA", {
        headers: { "x-request-id": "req-inst-list" },
      }),
    );
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("x-request-id")).toBe("req-inst-list");
    expect(listRes.headers.get("cache-control")).toBe("no-store");

    const createRes = await postAdminInstrument(
      new Request("http://localhost/api/admin/instruments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ticker: "NVDA",
          mic: "XNAS",
          name: "NVIDIA",
          assetClass: "Stocks",
          listingCountry: "US",
          exposureRegion: "United States",
          currency: "USD",
        }),
      }),
    );
    expect(createRes.status).toBe(201);

    const patchRes = await patchAdminInstrument(
      new Request(`http://localhost/api/admin/instruments/${INST_ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ exposureRegion: "Global" }),
      }),
      { params: Promise.resolve({ id: INST_ID }) },
    );
    expect(patchRes.status).toBe(200);

    const splitRes = await postCorporateSplit(
      new Request(`http://localhost/api/admin/instruments/${INST_ID}/corporate-split`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ effectiveDate: "2026-12-15", splitRatio: "4.00000000" }),
      }),
      { params: Promise.resolve({ id: INST_ID }) },
    );
    expect(splitRes.status).toBe(201);
  });

  it("handles Data Health, Manual Sync, Invites, Users & Audit Logs routes", async () => {
    mockService.getMarketDataHealth.mockResolvedValue({ activeTargetsCount: 5 });
    mockService.triggerManualMarketSync.mockResolvedValue({ syncResult: { quotesSucceeded: 5 } });
    mockService.listInvites.mockResolvedValue([]);
    mockService.createAdminInvite.mockResolvedValue({ id: "inv-1", inviteCode: "VSTR-1234-5678" });
    mockService.listAdminUsers.mockResolvedValue([]);
    mockService.updateAdminUser.mockResolvedValue({ id: USER_ID, status: "ACTIVE" });
    mockService.listAdminAuditLogs.mockResolvedValue({ items: [], total: 0, page: 1, limit: 25, totalPages: 1 });

    expect((await getDataHealth(new Request("http://localhost/api/admin/data-health"))).status).toBe(200);
    expect((await postDataHealthSync(new Request("http://localhost/api/admin/data-health/sync", { method: "POST" }))).status).toBe(200);
    expect((await getAdminInvites(new Request("http://localhost/api/admin/invites"))).status).toBe(200);
    expect((await postAdminInvite(new Request("http://localhost/api/admin/invites", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expiresInDays: 7 }) }))).status).toBe(201);
    expect((await getAdminUsers(new Request("http://localhost/api/admin/users"))).status).toBe(200);
    expect(
      (
        await patchAdminUser(
          new Request(`http://localhost/api/admin/users/${USER_ID}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ resetTwoFactor: true }),
          }),
          { params: Promise.resolve({ id: USER_ID }) },
        )
      ).status,
    ).toBe(200);
    expect((await getAdminAuditLogs(new Request("http://localhost/api/admin/audit-logs?page=1&limit=25"))).status).toBe(200);
  });

  it("sets and clears HttpOnly SameSite=Lax vestra_impersonation cookie on start/stop", async () => {
    mockService.startAdminImpersonation.mockResolvedValue({
      status: {
        active: true,
        targetUserId: USER_ID,
        targetEmail: "jan@example.com",
        consentId: "44444444-4444-4444-8444-444444444444",
        expiresAt: "2026-12-09T12:00:00.000Z",
      },
      cookieValue: "encodedPayload.signature",
      maxAgeSeconds: 1800,
    });
    mockService.stopAdminImpersonation.mockResolvedValue({ active: false });

    const startRes = await postImpersonationStart(
      new Request("http://localhost/api/admin/impersonation/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ consentToken: "cst_0123456789abcdef" }),
      }),
    );
    expect(startRes.status).toBe(200);
    const setCookie = startRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${IMPERSONATION_COOKIE_NAME}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Max-Age=1800");

    const stopRes = await postImpersonationStop(
      new Request("http://localhost/api/admin/impersonation/stop", {
        method: "POST",
      }),
    );
    expect(stopRes.status).toBe(200);
    const clearCookie = stopRes.headers.get("set-cookie") ?? "";
    expect(clearCookie).toContain(`${IMPERSONATION_COOKIE_NAME}=`);
    expect(clearCookie).toContain("Max-Age=0");
    expect(clearCookie).toContain("HttpOnly");
  });
});
