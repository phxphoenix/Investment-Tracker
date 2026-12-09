// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivacyProvider } from "@/components/PrivacyProvider";
import type { BrokerAccountDto } from "@/contracts/accounts";
import type { TransactionDto } from "@/contracts/transactions";
import {
  TransactionLedgerView,
  type LedgerInstrumentOption,
} from "@/features/transaction-ledger/components/TransactionLedgerView";

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/ledger",
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

const ACCT_XTB: BrokerAccountDto = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "XTB",
  brokerPreset: "XTB",
  currency: "PLN",
  createdAt: "2026-10-01T09:00:00.000Z",
  transactionCount: 2,
};

const ACCT_IKE: BrokerAccountDto = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "mBank IKE",
  brokerPreset: "MBANK",
  currency: "PLN",
  createdAt: "2026-10-02T09:00:00.000Z",
  transactionCount: 1,
};

const ACCT_CRYPTO: BrokerAccountDto = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Crypto",
  brokerPreset: "CUSTOM",
  currency: "USD",
  createdAt: "2026-10-03T09:00:00.000Z",
  transactionCount: 1,
};

const INST_CDR: LedgerInstrumentOption = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  ticker: "CDR.WA",
  mic: "XWAR",
  isin: "PLOPTTC00011",
  name: "CD PROJEKT S.A.",
  currency: "PLN",
  assetClass: "Stocks",
};

const INST_BTC: LedgerInstrumentOption = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  ticker: "BTC-USD",
  mic: "CRYPTO",
  isin: null,
  name: "Bitcoin",
  currency: "USD",
  assetClass: "Cryptocurrencies",
};

const INST_EUNL: LedgerInstrumentOption = {
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  ticker: "EUNL.DE",
  mic: "XETR",
  isin: "IE00B4L5Y983",
  name: "iShares Core MSCI World UCITS ETF",
  currency: "EUR",
  assetClass: "ETF",
};

const SAMPLE_TRANSACTIONS: TransactionDto[] = [
  {
    id: "tx-1",
    accountId: ACCT_CRYPTO.id,
    accountName: "Crypto",
    instrumentId: INST_BTC.id,
    ticker: "BTC-USD",
    mic: "CRYPTO",
    isin: null,
    instrumentName: "Bitcoin",
    type: "BUY",
    executedAt: "2026-12-06T18:15:00.000Z",
    quantity: "0.12345678",
    unitPrice: "21450.00000000",
    currency: "USD",
    fxRateToPln: "3.98420000",
    fxSource: "NBP_CARRY_FORWARD",
    fee: "4.50000000",
    splitRatio: null,
    notes: null,
    createdAt: "2026-12-06T18:15:05.000Z",
  },
  {
    id: "tx-2",
    accountId: ACCT_XTB.id,
    accountName: "XTB",
    instrumentId: INST_CDR.id,
    ticker: "CDR.WA",
    mic: "XWAR",
    isin: "PLOPTTC00011",
    instrumentName: "CD PROJEKT S.A.",
    type: "BUY",
    executedAt: "2026-12-01T10:00:00.000Z",
    quantity: "5.00000000",
    unitPrice: "150.00000000",
    currency: "PLN",
    fxRateToPln: "1.00000000",
    fxSource: "IDENTITY_PLN",
    fee: "0.00000000",
    splitRatio: null,
    notes: null,
    createdAt: "2026-12-01T10:00:05.000Z",
  },
  {
    id: "tx-3",
    accountId: ACCT_XTB.id,
    accountName: "XTB",
    instrumentId: INST_CDR.id,
    ticker: "CDR.WA",
    mic: "XWAR",
    isin: "PLOPTTC00011",
    instrumentName: "CD PROJEKT S.A.",
    type: "SPLIT",
    executedAt: "2026-12-02T08:00:00.000Z",
    quantity: "0.00000000",
    unitPrice: "0.00000000",
    currency: "PLN",
    fxRateToPln: "1.00000000",
    fxSource: "IDENTITY_PLN",
    fee: "0.00000000",
    splitRatio: "4.00000000",
    notes: "4:1 split",
    createdAt: "2026-12-02T08:00:05.000Z",
  },
  {
    id: "tx-4",
    accountId: ACCT_IKE.id,
    accountName: "mBank IKE",
    instrumentId: INST_EUNL.id,
    ticker: "EUNL.DE",
    mic: "XETR",
    isin: "IE00B4L5Y983",
    instrumentName: "iShares Core MSCI World UCITS ETF",
    type: "DIVIDEND",
    executedAt: "2026-11-18T09:00:00.000Z",
    quantity: "12.50000000",
    unitPrice: "2.40000000",
    currency: "EUR",
    fxRateToPln: "4.30150000",
    fxSource: "NBP_TABLE_A",
    fee: "0.00000000",
    splitRatio: null,
    notes: null,
    createdAt: "2026-11-18T09:00:05.000Z",
  },
];

describe("TransactionLedgerView UI (transaction-ledger.html fidelity, AC-5..AC-9, AC-21, AC-22)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    document.cookie = "vestra_privacy_mode=; Path=/; Max-Age=0";
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("filters rows by logical account switcher and operation type, and masks monetary cells in Privacy Mode (AC-5, AC-21)", async () => {
    const user = userEvent.setup();
    render(
      <PrivacyProvider>
        <TransactionLedgerView
          initialAccounts={[ACCT_XTB, ACCT_IKE, ACCT_CRYPTO]}
          initialTransactions={SAMPLE_TRANSACTIONS}
          initialNextCursor={null}
          instruments={[INST_CDR, INST_BTC, INST_EUNL]}
          initialHeldQuantities={{
            [`${ACCT_XTB.id}::${INST_CDR.id}`]: "20.00000000",
          }}
        />
      </PrivacyProvider>,
    );

    const table = screen.getByRole("table");
    expect(within(table).getByText("BTC-USD")).toBeInTheDocument();
    expect(within(table).getByText("EUNL.DE")).toBeInTheDocument();
    expect(within(table).getByText("0.12345678")).toBeInTheDocument();
    expect(within(table).getByText("21,450.00 USD")).toBeInTheDocument();

    // Switch to XTB account pill
    await user.click(screen.getByRole("button", { name: "XTB" }));
    expect(within(table).queryByText("BTC-USD")).not.toBeInTheDocument();
    expect(within(table).getAllByText("CDR.WA")).toHaveLength(2);

    // Filter by SPLIT operation type
    await user.selectOptions(
      screen.getByLabelText(/Filter by operation type/i),
      "SPLIT",
    );
    expect(within(table).getAllByText("CDR.WA")).toHaveLength(1);
    expect(within(table).getByText(/Ratio 4\.00000000/i)).toBeInTheDocument();

    // Reset to All Accounts & All Types, then toggle Privacy Mode On
    await user.click(screen.getByRole("button", { name: /All Accounts/i }));
    await user.selectOptions(
      screen.getByLabelText(/Filter by operation type/i),
      "ALL",
    );

    const privacyToggle = screen.getByRole("button", { name: /Privacy Mode: Off/i });
    await user.click(privacyToggle);

    expect(screen.getByRole("button", { name: /Privacy Mode: On/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(table).queryByText("21,450.00 USD")).not.toBeInTheDocument();
    expect(within(table).getAllByText("•••• USD").length).toBeGreaterThan(0);
    // Non-monetary fractional quantity remains visible
    expect(within(table).getByText("0.12345678")).toBeInTheDocument();
  });

  it("opens New Logical Account modal, creates account via POST /api/accounts, and closes on Escape (AC-5)", async () => {
    const user = userEvent.setup();
    const createdAcct: BrokerAccountDto = {
      id: "44444444-4444-4444-8444-444444444444",
      name: "XTB IKZE",
      brokerPreset: "XTB",
      currency: "PLN",
      createdAt: "2026-12-09T10:00:00.000Z",
      transactionCount: 0,
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ account: createdAcct }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(
      <PrivacyProvider>
        <TransactionLedgerView
          initialAccounts={[]}
          initialTransactions={[]}
          initialNextCursor={null}
          instruments={[INST_CDR]}
          initialHeldQuantities={{}}
        />
      </PrivacyProvider>,
    );

    // Empty state rendered initially
    expect(
      screen.getByRole("heading", { name: /No Transactions Recorded in This Ledger/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /\+ Logical Account/i }));
    const dialog = await screen.findByRole("dialog", {
      name: /Create Logical Broker Account/i,
    });
    expect(dialog).toBeInTheDocument();

    // Test Escape closes modal cleanly
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Create Logical Broker Account/i }),
      ).not.toBeInTheDocument();
    });

    // Reopen and submit
    await user.click(screen.getByRole("button", { name: /\+ Logical Account/i }));
    await user.type(screen.getByLabelText(/Logical Account Name/i), "XTB IKZE");
    await user.selectOptions(screen.getByLabelText(/Default Broker Preset/i), "XTB");
    await user.click(screen.getByRole("button", { name: /Create Account/i }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/accounts",
        expect.objectContaining({ method: "POST" }),
      );
      expect(screen.getByRole("button", { name: "XTB IKZE" })).toBeInTheDocument();
    });
  });

  it("auto-resolves NBP FX carry-forward rate, toggles SPLIT ratio input, and displays 422 INSUFFICIENT_HOLDINGS inline (AC-8, AC-9, AC-22)", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const target = String(url);
      if (target.startsWith("/api/fx/resolve")) {
        return new Response(
          JSON.stringify({
            currency: "USD",
            requestedDate: "2026-12-06",
            resolvedRateDate: "2026-12-04",
            rateToPln: "3.98420000",
            source: "NBP_CARRY_FORWARD",
            isCarryForward: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (target === "/api/transactions") {
        return new Response(
          JSON.stringify({
            code: "INSUFFICIENT_HOLDINGS",
            status: 422,
            title: "Insufficient Holdings",
            detail: "Sell quantity 6.00000000 exceeds held balance 5.00000000.",
            errors: [
              {
                pointer: "/quantity",
                code: "INSUFFICIENT_HOLDINGS",
                message: "Available holdings at timestamp: 5.00000000",
              },
            ],
          }),
          { status: 422, headers: { "Content-Type": "application/problem+json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    render(
      <PrivacyProvider>
        <TransactionLedgerView
          initialAccounts={[ACCT_XTB]}
          initialTransactions={[SAMPLE_TRANSACTIONS[1]!]}
          initialNextCursor={null}
          instruments={[INST_CDR, INST_BTC]}
          initialHeldQuantities={{
            [`${ACCT_XTB.id}::${INST_CDR.id}`]: "5.00000000",
          }}
        />
      </PrivacyProvider>,
    );

    await user.click(screen.getByRole("button", { name: /\+ New Transaction/i }));
    const modal = await screen.findByRole("dialog", {
      name: /Record Ledger Transaction/i,
    });
    expect(modal).toBeInTheDocument();

    // Selecting BTC (USD) triggers /api/fx/resolve and surfaces carry-forward callout
    await user.selectOptions(
      screen.getByLabelText(/Instrument \(Ticker \/ ISIN\)/i),
      INST_BTC.id,
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/api/fx/resolve?currency=USD"),
        expect.anything(),
      );
      expect(within(modal).getByText(/NBP Table A Auto-Resolve/i)).toBeInTheDocument();
      expect(within(modal).getAllByText(/NBP_CARRY_FORWARD/i).length).toBeGreaterThan(0);
      expect(within(modal).getByLabelText(/FX Rate to PLN/i)).toHaveValue("3.98420000");
    });

    // Switching type to SPLIT reveals Split Multiplier Ratio field
    await user.selectOptions(within(modal).getByLabelText(/Operation Type/i), "SPLIT");
    expect(within(modal).getByLabelText(/Split Multiplier Ratio/i)).toBeVisible();

    // Switch to SELL CDR.WA with oversell qty -> server 422 INSUFFICIENT_HOLDINGS rendered inline + alert banner
    await user.selectOptions(
      within(modal).getByLabelText(/Instrument \(Ticker \/ ISIN\)/i),
      INST_CDR.id,
    );
    await user.selectOptions(within(modal).getByLabelText(/Operation Type/i), "SELL");
    const qtyInput = within(modal).getByLabelText(/Quantity \(up to 8 decimals\)/i);
    await user.clear(qtyInput);
    await user.type(qtyInput, "6.00000000");
    await user.click(within(modal).getByRole("button", { name: /Save Ledger Entry/i }));

    await waitFor(() => {
      expect(qtyInput).toHaveAttribute("aria-invalid", "true");
      expect(within(modal).getByRole("alert")).toHaveTextContent(/INSUFFICIENT_HOLDINGS/i);
    });
  });

  it("supports editing and deleting a transaction from the ledger table", async () => {
    const user = userEvent.setup();
    const updatedTx: TransactionDto = {
      ...SAMPLE_TRANSACTIONS[1]!,
      unitPrice: "155.00000000",
      notes: "Updated fill",
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ transaction: updatedTx }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, id: SAMPLE_TRANSACTIONS[1]!.id }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    render(
      <PrivacyProvider>
        <TransactionLedgerView
          initialAccounts={[ACCT_XTB]}
          initialTransactions={[SAMPLE_TRANSACTIONS[1]!]}
          initialNextCursor={null}
          instruments={[INST_CDR]}
          initialHeldQuantities={{
            [`${ACCT_XTB.id}::${INST_CDR.id}`]: "5.00000000",
          }}
        />
      </PrivacyProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Edit/i }));
    const priceInput = screen.getByLabelText(/Unit Price/i);
    await user.clear(priceInput);
    await user.type(priceInput, "155.00");
    await user.click(screen.getByRole("button", { name: /Update Ledger Entry/i }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        `/api/transactions/${SAMPLE_TRANSACTIONS[1]!.id}`,
        expect.objectContaining({ method: "PATCH" }),
      );
      expect(screen.getByText("155.00 PLN")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Delete/i }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        `/api/transactions/${SAMPLE_TRANSACTIONS[1]!.id}`,
        expect.objectContaining({ method: "DELETE" }),
      );
      expect(
        screen.getByRole("heading", { name: /No Transactions Recorded in This Ledger/i }),
      ).toBeInTheDocument();
    });
  });
});
