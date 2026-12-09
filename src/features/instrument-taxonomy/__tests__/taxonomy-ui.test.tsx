// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InstrumentDto } from "@/contracts/instruments";
import { PrivacyProvider } from "@/components/PrivacyProvider";
import { InstrumentTaxonomyView } from "@/features/instrument-taxonomy/components/InstrumentTaxonomyView";

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/instruments",
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

const INST_EUNL_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INST_CDR_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeSampleInstruments(): InstrumentDto[] {
  return [
    {
      id: INST_EUNL_ID,
      isin: "IE00B4L5Y983",
      ticker: "EUNL.DE",
      mic: "XETR",
      name: "iShares Core MSCI World UCITS ETF",
      assetClass: "ETF",
      listingCountry: "DE",
      exposureRegion: "Developed World",
      currency: "EUR",
      isActive: true,
      assetClassOverride: null,
      exposureRegionOverride: "Global Equity",
      effectiveAssetClass: "ETF",
      effectiveExposureRegion: "Global Equity",
      tags: [
        { id: "t-1", name: "core" },
        { id: "t-2", name: "retirement" },
      ],
      cachedPrice: "99.18000000",
      priceCurrency: "EUR",
      priceFetchedAt: "2026-12-09T12:00:00.000Z",
      priceStatus: "FRESH",
    },
    {
      id: INST_CDR_ID,
      isin: "PLOPTTC00011",
      ticker: "CDR.WA",
      mic: "XWAR",
      name: "CD PROJEKT S.A.",
      assetClass: "Stocks",
      listingCountry: "PL",
      exposureRegion: "Poland",
      currency: "PLN",
      isActive: true,
      assetClassOverride: null,
      exposureRegionOverride: null,
      effectiveAssetClass: "Stocks",
      effectiveExposureRegion: "Poland",
      tags: [{ id: "t-3", name: "dividend" }],
      cachedPrice: "188.50000000",
      priceCurrency: "PLN",
      priceFetchedAt: "2026-12-09T12:00:00.000Z",
      priceStatus: "FRESH",
    },
  ];
}

describe("InstrumentTaxonomyView UI (instrument-taxonomy.html fidelity, AC-10, AC-11)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders global dictionary with personal overrides, filters via search, and handles empty reset", async () => {
    const user = userEvent.setup();
    render(
      <PrivacyProvider>
        <InstrumentTaxonomyView initialInstruments={makeSampleInstruments()} />
      </PrivacyProvider>,
    );

    const table = screen.getByRole("table");
    expect(within(table).getByText("EUNL.DE")).toBeInTheDocument();
    expect(within(table).getByText("Global Equity (Override)")).toBeInTheDocument();
    expect(within(table).getByText("Global default: Developed World")).toBeInTheDocument();
    expect(within(table).getByText("#retirement")).toBeInTheDocument();

    const searchInput = screen.getByLabelText(/Search instruments by ticker, ISIN or MIC/i);
    await user.type(searchInput, "CDR.WA");

    expect(screen.queryByText("EUNL.DE")).not.toBeInTheDocument();
    expect(screen.getByText("CDR.WA")).toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, "NONEXISTENT_TICKER");
    expect(
      screen.getByRole("heading", { name: /No Instruments Match Search Query/i }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Show All Global Instruments/i }),
    );
    expect(screen.getByText("EUNL.DE")).toBeInTheDocument();
    expect(screen.getByText("CDR.WA")).toBeInTheDocument();
  });

  it("opens Customize drawer, enforces 50-char tag validation (aria-invalid), adds/removes tags, and saves override", async () => {
    const user = userEvent.setup();
    const initial = makeSampleInstruments();
    const withAddedTag: InstrumentDto = {
      ...initial[0]!,
      tags: [...initial[0]!.tags, { id: "t-new", name: "dividend-growth" }],
    };
    const withSavedOverride: InstrumentDto = {
      ...withAddedTag,
      exposureRegionOverride: "All-World Equity",
      effectiveExposureRegion: "All-World Equity",
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tag: { id: "t-new", name: "dividend-growth" },
            instrument: withAddedTag,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ instrument: withSavedOverride }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    render(
      <PrivacyProvider>
        <InstrumentTaxonomyView initialInstruments={initial} />
      </PrivacyProvider>,
    );

    const customizeBtns = screen.getAllByRole("button", { name: /^Customize$/i });
    await user.click(customizeBtns[0]!);

    const dialog = await screen.findByRole("dialog", {
      name: /Customize Taxonomy: EUNL\.DE/i,
    });
    expect(dialog).toBeInTheDocument();

    const tagInput = within(dialog).getByLabelText(/Custom User Tags/i);
    await user.type(tagInput, "x".repeat(51));
    await user.click(within(dialog).getByRole("button", { name: /Add Tag/i }));

    expect(tagInput).toHaveAttribute("aria-invalid", "true");
    expect(
      within(dialog).getByText(/Tag must be between 1 and 50 characters/i),
    ).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();

    await user.clear(tagInput);
    await user.type(tagInput, "dividend-growth");
    await user.click(within(dialog).getByRole("button", { name: /Add Tag/i }));

    await waitFor(() => {
      expect(within(dialog).getByText("#dividend-growth")).toBeInTheDocument();
    });

    const exposureInput = within(dialog).getByLabelText(/Exposure Region Override/i);
    await user.clear(exposureInput);
    await user.type(exposureInput, "All-World Equity");
    await user.click(
      within(dialog).getByRole("button", { name: /Save Personal Override/i }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Customize Taxonomy: EUNL\.DE/i }),
      ).not.toBeInTheDocument();
      expect(screen.getByText("All-World Equity (Override)")).toBeInTheDocument();
    });
  });

  it("closes Customize drawer on Escape key", async () => {
    const user = userEvent.setup();
    render(
      <PrivacyProvider>
        <InstrumentTaxonomyView initialInstruments={makeSampleInstruments()} />
      </PrivacyProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: /Edit EUNL\.DE Override & Tags/i }),
    );
    expect(
      await screen.findByRole("dialog", { name: /Customize Taxonomy: EUNL\.DE/i }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Customize Taxonomy: EUNL\.DE/i }),
      ).not.toBeInTheDocument();
    });
  });
});
