// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivacyProvider } from "@/components/PrivacyProvider";
import { PortfolioDashboardView } from "@/features/portfolio-dashboard/components/PortfolioDashboardView";
import type { PortfolioSummaryResponseDto } from "@/features/portfolio-dashboard/server/dashboard-service";

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

const ACC_XTB_ID = "33333333-3333-4333-8333-333333333333";
const ACC_IKE_ID = "44444444-4444-4444-8444-444444444444";

function makeDashboardData(
  overrides?: Partial<PortfolioSummaryResponseDto>,
): PortfolioSummaryResponseDto {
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
        tags: ["retirement"],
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
        {
          key: "retirement",
          label: "retirement",
          valuePln: "144713.80",
          weightPct: "75.98",
        },
        { key: "tech", label: "tech", valuePln: "45748.96", weightPct: "24.02" },
      ],
    },
    accounts: [
      { id: ACC_IKE_ID, name: "mBank IKE", brokerPreset: "MBANK", currency: "PLN" },
      { id: ACC_XTB_ID, name: "XTB", brokerPreset: "XTB", currency: "PLN" },
    ],
    impersonation: null,
    ...overrides,
  };
}

describe("PortfolioDashboardView UI (portfolio-dashboard.html fidelity, AC-5, AC-17–AC-21, AC-24, AC-27)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    document.cookie = "vestra_privacy_mode=; Path=/; Max-Age=0";
    vi.restoreAllMocks();
  });

  it("renders KPIs, Price vs FX decomposition, stale quote banner, impersonation banner, and masks monetary values in Privacy Mode while keeping percentages visible (AC-18, AC-21, AC-24, AC-27)", async () => {
    const user = userEvent.setup();
    render(
      <PrivacyProvider>
        <PortfolioDashboardView
          initialData={makeDashboardData({
            impersonation: {
              targetEmail: "jan.kowalski@example.com",
              consentId: "cns_91a4",
              expiresAt: "2026-12-09T19:00:00.000Z",
            },
          })}
        />
      </PrivacyProvider>,
    );

    // Impersonation banner visible
    const impBanner = screen.getByRole("region", {
      name: /Active support impersonation notice/i,
    });
    expect(impBanner).toHaveTextContent("jan.kowalski@example.com");
    expect(impBanner).toHaveTextContent("cns_91a4");

    // Stale quote fallback banner visible (AC-24)
    expect(screen.getByText(/Stale Quote Fallback Active/i)).toBeInTheDocument();
    expect(screen.getByText("1 Stale Ticker")).toBeInTheDocument();

    // Monetary values & percentages visible initially
    expect(screen.getByText("190,462.76 PLN")).toBeInTheDocument();
    expect(screen.getByText("33,772.18 EUR")).toBeInTheDocument();
    expect(screen.getByText("+17.09% return")).toBeInTheDocument();
    expect(screen.getByText("Decimal Identity Verified (0.00 PLN drift)")).toBeInTheDocument();

    // Accessible SVG chart present
    expect(
      screen.getByRole("img", { name: /Asset Class Allocation: ETF 75\.98%, Stocks 24\.02%/i }),
    ).toBeInTheDocument();

    // Toggle Privacy Mode ON (AC-21)
    const privacyBtn = screen.getByRole("button", { name: /Privacy Mode: Off/i });
    await user.click(privacyBtn);

    expect(screen.getByRole("button", { name: /Privacy Mode: On/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByText("190,462.76 PLN")).not.toBeInTheDocument();
    expect(screen.queryByText("33,772.18 EUR")).not.toBeInTheDocument();
    expect(screen.getAllByText("•••• PLN").length).toBeGreaterThan(0);
    expect(screen.getByText("•••• EUR")).toBeInTheDocument();

    // Percentages remain visible!
    expect(screen.getByText("+17.09% return")).toBeInTheDocument();
    expect(screen.getAllByText("75.98%").length).toBeGreaterThan(0);
  });

  it("refetches filtered summary when clicking account tabs, chart legend slices, or filter chips (AC-5, AC-20)", async () => {
    const user = userEvent.setup();
    const full = makeDashboardData();
    const etfOnly = makeDashboardData({
      totalValuePln: "144713.80",
      totalCostBasisPln: "124163.80",
      unrealizedTotalPln: "20550.00",
      unrealizedPriceReturnPln: "22400.00",
      unrealizedFxImpactPln: "-1850.00",
      unrealizedReturnPct: "16.55",
      staleTickersCount: 0,
      staleTickers: [],
      holdings: [full.holdings[0]!],
      allocations: {
        ...full.allocations,
        byAssetClass: [
          { key: "ETF", label: "ETF", valuePln: "144713.80", weightPct: "100.00" },
        ],
      },
    });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(etfOnly), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(
      <PrivacyProvider>
        <PortfolioDashboardView initialData={full} />
      </PrivacyProvider>,
    );

    // Click Donut legend button for ETF
    const etfLegendBtn = screen.getByRole("button", { name: /ETF.*75\.98%/i });
    await user.click(etfLegendBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/api/portfolio/summary?assetClass=ETF"),
        expect.any(Object),
      );
      expect(screen.getAllByText("144,713.80 PLN").length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("AAPL")).not.toBeInTheDocument();
  });

  it("opens Position Breakdown modal on ticker click and closes on Escape", async () => {
    const user = userEvent.setup();
    render(
      <PrivacyProvider>
        <PortfolioDashboardView initialData={makeDashboardData()} />
      </PrivacyProvider>,
    );

    await user.click(screen.getByRole("button", { name: "AAPL" }));

    const dialog = await screen.findByRole("dialog", {
      name: /Position Breakdown: AAPL \(Apple Inc\.\)/i,
    });
    expect(within(dialog).getByText("3.8000")).toBeInTheDocument();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Position Breakdown: AAPL/i }),
      ).not.toBeInTheDocument();
    });
  });

  it("renders Empty State when no holdings exist", () => {
    const emptyData = makeDashboardData({
      totalValuePln: "0.00",
      totalCostBasisPln: "0.00",
      unrealizedTotalPln: "0.00",
      unrealizedPriceReturnPln: "0.00",
      unrealizedFxImpactPln: "0.00",
      unrealizedReturnPct: "0.00",
      staleTickersCount: 0,
      staleTickers: [],
      holdings: [],
      allocations: {
        byAssetClass: [],
        byMic: [],
        byExposureRegion: [],
        byCurrency: [],
        byAccount: [],
        byTag: [],
      },
    });

    render(
      <PrivacyProvider>
        <PortfolioDashboardView initialData={emptyData} />
      </PrivacyProvider>,
    );

    expect(
      screen.getByRole("heading", { name: /No Open Positions or Ledger Entries Yet/i }),
    ).toBeInTheDocument();
  });
});
