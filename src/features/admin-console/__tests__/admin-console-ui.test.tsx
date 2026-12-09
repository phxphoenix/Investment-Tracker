// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivacyProvider } from "@/components/PrivacyProvider";
import { AdminConsoleView } from "@/features/admin-console/components/AdminConsoleView";
import type { AdminConsoleBootstrapDto } from "@/features/admin-console/contracts";

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin",
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

const INST_NVDA_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_1_ID = "11111111-1111-4111-8111-111111111111";
const USER_2_ID = "22222222-2222-4222-8222-222222222222";

function makeBootstrapData(): AdminConsoleBootstrapDto {
  return {
    adminEmail: "admin@example.com",
    instruments: [
      {
        id: INST_NVDA_ID,
        isin: "US67066G1040",
        ticker: "NVDA",
        mic: "XNAS",
        name: "NVIDIA Corporation",
        assetClass: "Stocks",
        listingCountry: "US",
        exposureRegion: "United States",
        currency: "USD",
        isActive: true,
        cachedPrice: "138.25000000",
        priceCurrency: "USD",
        priceFetchedAt: "2026-12-09T10:30:00.000Z",
        priceStatus: "FRESH",
        priceProvider: "yahoo-finance2",
        lastError: null,
      },
    ],
    corporateActions: [],
    dataHealth: {
      activeTargetsCount: 12,
      freshCount: 11,
      staleOrErrorCount: 1,
      staleThresholdMinutes: 90,
      lastSyncAt: "2026-12-09T10:30:00.000Z",
      lastNbpFxAt: "2026-12-09T10:25:00.000Z",
      staleTickers: [
        {
          instrumentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          ticker: "CDR.WA",
          mic: "XWAR",
          currency: "PLN",
          provider: "yahoo-finance2",
          status: "ERROR",
          fetchedAt: "2026-12-09T08:00:00.000Z",
          lastError: "HTTP 429 rate limited",
        },
      ],
      recentSyncLogs: [
        {
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          provider: "yahoo-finance2",
          status: "PARTIAL",
          tickersAttempted: 12,
          tickersSucceeded: 11,
          tickersFailed: 1,
          errorSummary: "CDR.WA: HTTP 429",
          startedAt: "2026-12-09T10:29:00.000Z",
          finishedAt: "2026-12-09T10:30:00.000Z",
        },
      ],
    },
    users: [
      {
        id: USER_1_ID,
        email: "jan.kowalski@example.com",
        name: "Jan Kowalski",
        role: "USER",
        status: "ACTIVE",
        planTier: "PRO",
        twoFactorEnabled: true,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
      {
        id: USER_2_ID,
        email: "ewa.nowak@example.com",
        name: "Ewa Nowak",
        role: "USER",
        status: "PENDING_APPROVAL",
        planTier: "FREE",
        twoFactorEnabled: false,
        createdAt: "2026-12-02T10:00:00.000Z",
      },
    ],
    invites: [
      {
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        codePrefix: "VSTR-84K2",
        createdBy: "99999999-9999-4999-8999-999999999999",
        usedBy: null,
        expiresAt: "2026-12-16T10:00:00.000Z",
        usedAt: null,
        createdAt: "2026-12-09T10:00:00.000Z",
      },
    ],
    auditLogs: {
      items: [
        {
          id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          adminId: "99999999-9999-4999-8999-999999999999",
          targetUserId: USER_1_ID,
          consentId: null,
          action: "ADMIN_PORTFOLIO_ACCESS_DENIED",
          resourceType: "portfolio",
          resourceId: "/api/portfolio/summary",
          metadataJson: {},
          createdAt: "2026-12-09T10:32:10.000Z",
          adminEmail: "admin@example.com",
          targetEmail: "jan.kowalski@example.com",
        },
      ],
      total: 1,
      page: 1,
      limit: 25,
      totalPages: 1,
    },
    impersonationStatus: { active: false },
    featureFlags: {
      adminImpersonation: true,
      backgroundSyncEnabled: true,
    },
  };
}

describe("AdminConsoleView UI (admin-console.html fidelity, AC-2, AC-23..AC-27)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders Privacy-by-Design banner, KPIs, user metadata without balances, and handles invite + 2FA reset (AC-2, AC-25, AC-26)", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/admin/invites") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
            codePrefix: "VSTR-93M7",
            createdBy: "999",
            usedBy: null,
            expiresAt: "2026-12-16T10:00:00.000Z",
            usedAt: null,
            createdAt: "2026-12-09T10:45:00.000Z",
            inviteCode: "VSTR-93M7AB-C1D2E3",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith(`/api/admin/users/${USER_1_ID}`) && init?.method === "PATCH") {
        return new Response(
          JSON.stringify({
            user: {
              ...makeBootstrapData().users[0],
              twoFactorEnabled: false,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("/api/admin/audit-logs")) {
        return new Response(JSON.stringify(makeBootstrapData().auditLogs), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PrivacyProvider>
        <AdminConsoleView initialData={makeBootstrapData()} />
      </PrivacyProvider>,
    );

    expect(
      screen.getByText(/Zero Default Portfolio Access Enforced/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/12 Active/i)).toBeInTheDocument();
    expect(screen.getByText(/11 \/ 12 Fresh/i)).toBeInTheDocument();
    expect(screen.getByText("ADMIN_PORTFOLIO_ACCESS_DENIED")).toBeInTheDocument();

    // Generate invite code
    await user.click(screen.getByRole("button", { name: /Generate Invite Code/i }));
    await waitFor(() => {
      expect(screen.getByText("VSTR-93M7AB-C1D2E3")).toBeInTheDocument();
    });

    // Reset 2FA for Jan Kowalski
    await user.click(screen.getByRole("button", { name: /Reset 2FA/i }));
    await waitFor(() => {
      expect(screen.getByText(/2FA reset recorded for jan\.kowalski@example\.com/i)).toBeInTheDocument();
    });
  });

  it("opens Global Split / Instrument modal, publishes SPLIT, supports Escape key focus restore (AC-26)", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/corporate-split") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            corporateAction: {
              id: "12345678-1234-4123-8123-123456789012",
              instrumentId: INST_NVDA_ID,
              ticker: "NVDA",
              mic: "XNAS",
              actionType: "SPLIT",
              effectiveDate: "2026-12-15",
              splitRatio: "4.00000000",
              notes: null,
              createdAt: "2026-12-09T11:00:00.000Z",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("/api/admin/audit-logs")) {
        return new Response(JSON.stringify(makeBootstrapData().auditLogs), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PrivacyProvider>
        <AdminConsoleView initialData={makeBootstrapData()} />
      </PrivacyProvider>,
    );

    const openBtn = screen.getByRole("button", {
      name: /\+ Publish Global Split \/ Instrument/i,
    });
    await user.click(openBtn);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();

    // Test Escape closes modal and restores focus
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(openBtn).toHaveFocus();

    // Reopen and submit SPLIT
    await user.click(openBtn);
    const activeDialog = await screen.findByRole("dialog");
    await user.click(
      within(activeDialog).getByRole("button", { name: /Publish & Audit Log/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByText(/Global SPLIT published for NVDA/i)).toBeInTheDocument();
  });

  it("handles consent-based impersonation errors, start/stop banner, manual sync, and tab navigation (AC-23, AC-24, AC-27)", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/admin/impersonation/start") && init?.method === "POST") {
        const parsed = JSON.parse(String(init.body ?? "{}")) as {
          consentToken?: string;
        };
        if (parsed.consentToken === "cst_invalid_token_0000") {
          return new Response(
            JSON.stringify({
              code: "CONSENT_INVALID",
              detail: "403 ADMIN_CONSENT_REQUIRED: Token revoked or invalid.",
            }),
            { status: 403, headers: { "Content-Type": "application/problem+json" } },
          );
        }
        return new Response(
          JSON.stringify({
            active: true,
            targetUserId: USER_1_ID,
            targetEmail: "jan.kowalski@example.com",
            consentId: "99998888-7777-4666-8555-444433332222",
            expiresAt: "2026-12-09T12:00:00.000Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/admin/impersonation/stop") && init?.method === "POST") {
        return new Response(JSON.stringify({ active: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/admin/data-health/sync") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            syncResult: {
              skipped: false,
              targetsCount: 12,
              quotesSucceeded: 12,
              quotesFailed: 0,
              fxRatesUpserted: 4,
              logs: [],
            },
            dataHealth: {
              ...makeBootstrapData().dataHealth,
              freshCount: 12,
              staleOrErrorCount: 0,
              staleTickers: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("/api/admin/audit-logs")) {
        return new Response(JSON.stringify(makeBootstrapData().auditLogs), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <PrivacyProvider>
        <AdminConsoleView initialData={makeBootstrapData()} />
      </PrivacyProvider>,
    );

    const tokenInput = screen.getByLabelText(/User-Issued Consent Token/i);
    await user.type(tokenInput, "cst_invalid_token_0000");
    await user.click(screen.getByRole("button", { name: /Start Support View/i }));

    await waitFor(() => {
      expect(tokenInput).toHaveAttribute("aria-invalid", "true");
    });

    await user.clear(tokenInput);
    await user.type(tokenInput, "cst_valid_token_7f2b91a4c8e0");
    await user.click(screen.getByRole("button", { name: /Start Support View/i }));

    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: /Active support impersonation notice/i }),
      ).toBeInTheDocument();
    });

    // End impersonation from banner
    const banner = screen.getByRole("region", {
      name: /Active support impersonation notice/i,
    });
    await user.click(within(banner).getByRole("button", { name: /End Support View/i }));
    await waitFor(() => {
      expect(
        screen.queryByRole("region", { name: /Active support impersonation notice/i }),
      ).not.toBeInTheDocument();
    });

    // Switch to Market Data Health tab and trigger manual sync
    await user.click(screen.getByRole("tab", { name: /Market Data Health/i }));
    expect(screen.getByText(/HTTP 429 rate limited/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Trigger Manual Sync/i }));
    await waitFor(() => {
      expect(screen.getByText(/12 quotes updated, 4 FX rates cached/i)).toBeInTheDocument();
    });
  });
});
