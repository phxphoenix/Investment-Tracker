// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivacyProvider } from "@/components/PrivacyProvider";
import type { ImportPreviewResponseDto } from "@/contracts/import-export";
import { CsvImportExportView } from "@/features/csv-import-export/components/CsvImportExportView";

vi.mock("next/navigation", () => ({
  usePathname: () => "/import-export",
}));

const samplePreview: ImportPreviewResponseDto = {
  preset: "XTB",
  filename: "xtb_statement_2026_q3.xlsx",
  detectedHeaders: ["Open time", "Type", "Symbol", "Volume", "Open price", "Currency"],
  summary: {
    totalRows: 3,
    newCount: 1,
    duplicateCount: 1,
    errorCount: 1,
  },
  rows: [
    {
      lineNumber: 2,
      accountName: "XTB",
      executedAt: "2026-07-04T10:15:00.000Z",
      type: "BUY",
      ticker: "EUNL.DE",
      quantity: "10.00000000",
      unitPrice: "96.40000000",
      currency: "EUR",
      fee: "0.00000000",
      notes: "=SUM(A1:A2)",
      dedupHash: "9b2100000000000000000000000000000000000000000000000000000000e41a",
      status: "NEW",
      instrumentId: "11111111-1111-4111-8111-111111111111",
      resolvedFxRateToPln: "4.28000000",
      resolvedFxSource: "NBP_TABLE_A",
    },
    {
      lineNumber: 14,
      accountName: "XTB",
      executedAt: "2026-06-18T11:02:00.000Z",
      type: "BUY",
      ticker: "CDR.WA",
      quantity: "5.00000000",
      unitPrice: "174.20000000",
      currency: "PLN",
      fee: "0.00000000",
      dedupHash: "4a1000000000000000000000000000000000000000000000000000000000c902",
      status: "DUPLICATE",
      instrumentId: "22222222-2222-4222-8222-222222222222",
      resolvedFxRateToPln: "1.00000000",
      resolvedFxSource: "IDENTITY_PLN",
    },
    {
      lineNumber: 19,
      accountName: "XTB",
      executedAt: "2026-08-01T09:05:00.000Z",
      type: "BUY",
      ticker: "AAPL",
      quantity: "abc",
      unitPrice: "220.00",
      currency: "USD",
      fee: "0",
      dedupHash: "err-19-000000000000000000000000000000000000000000000000000000000",
      status: "ERROR",
      errorMessage: "Invalid decimal quantity on line 19",
    },
  ],
  rowErrors: [
    {
      lineNumber: 19,
      field: "quantity",
      message: "Invalid decimal quantity on line 19",
    },
  ],
};

describe("CsvImportExportView 3-Step Wizard UI (csv-import-export.html fidelity, AC-12..AC-16)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders empty onboarding state, switches presets, uploads file for dry-run preview, and commits valid rows via confirmation modal", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(samplePreview), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            batchId: "99999999-9999-4999-8999-999999999999",
            insertedRows: 1,
            duplicateRows: 0,
          }),
          {
            status: 201,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );

    render(
      <PrivacyProvider>
        <CsvImportExportView />
      </PrivacyProvider>,
    );

    expect(
      screen.getByRole("heading", {
        name: /CSV \/ XLSX Import Wizard & Universal Export/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/OWASP Formula Injection Protection Active/i),
    ).toBeInTheDocument();

    // Step 1: Select XTB preset
    const xtbBtn = screen.getByRole("button", { name: /XTB \(\.xlsx \/ \.csv\)/i });
    await user.click(xtbBtn);
    expect(xtbBtn).toHaveAttribute("aria-pressed", "true");

    // Upload a file via hidden/labeled file input
    const fileInput = screen.getByLabelText(/Upload CSV or XLSX file/i);
    const file = new File(["dummy"], "xtb_statement_2026_q3.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    await user.upload(fileInput, file);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/import/preview",
        expect.objectContaining({ method: "POST" }),
      );
    });

    // Step 3 Dry-Run Preview & Validation Alert (AC-15)
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Dry-Run Validation Detected 1 Corrupted Row/i,
    );
    expect(screen.getByText("VALID_NEW")).toBeInTheDocument();
    expect(screen.getByText("DUPLICATE_SKIPPED")).toBeInTheDocument();
    expect(screen.getByText("ROW_ERROR")).toBeInTheDocument();
    expect(screen.getByText(/Invalid decimal quantity on line 19/i)).toBeInTheDocument();

    // Open confirmation modal (AC-14)
    const openCommitBtn = screen.getByRole("button", {
      name: /Commit 1 Valid Row/i,
    });
    await user.click(openCommitBtn);

    const dialog = await screen.findByRole("dialog", {
      name: /Confirm Atomic Ledger Import/i,
    });
    expect(dialog).toBeInTheDocument();

    const confirmBtn = within(dialog).getByRole("button", {
      name: /Commit 1 Valid Row/i,
    });
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        "/api/import/commit",
        expect.objectContaining({ method: "POST" }),
      );
    });

    expect(
      await screen.findByText(/Atomic import committed: 1 new transaction inserted/i),
    ).toBeInTheDocument();
  });

  it("supports CUSTOM_MAPPING interactive column mapper and Escape-key modal dismissal", async () => {
    const user = userEvent.setup();
    const customPreview: ImportPreviewResponseDto = {
      preset: "CUSTOM_MAPPING",
      filename: "custom.csv",
      detectedHeaders: ["Trade Date", "Asset", "Qty", "Price", "CCY", "Side"],
      summary: { totalRows: 1, newCount: 1, duplicateCount: 0, errorCount: 0 },
      rows: [
        {
          lineNumber: 2,
          accountName: "Imported",
          executedAt: "2026-08-05T14:00:00.000Z",
          type: "BUY",
          ticker: "MSFT",
          quantity: "3.00000000",
          unitPrice: "420.50000000",
          currency: "USD",
          fee: "0.00000000",
          dedupHash: "a1b2c3d4e5f607080910111213141516a1b2c3d4e5f607080910111213141516",
          status: "NEW",
          instrumentId: "33333333-3333-4333-8333-333333333333",
          resolvedFxRateToPln: "4.00000000",
          resolvedFxSource: "NBP_TABLE_A",
        },
      ],
      rowErrors: [],
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(customPreview), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(customPreview), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    render(
      <PrivacyProvider>
        <CsvImportExportView />
      </PrivacyProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Custom Mapping/i }));
    const fileInput = screen.getByLabelText(/Upload CSV or XLSX file/i);
    await user.upload(
      fileInput,
      new File(["Trade Date,Asset,Qty,Price,CCY,Side\n"], "custom.csv", {
        type: "text/csv",
      }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const dateSelect = screen.getByLabelText(/Source Column .* executedAt/i);
    await user.selectOptions(dateSelect, "Trade Date");
    await user.click(screen.getByRole("button", { name: /Re-Run Preview/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // Open modal then press Escape to close
    await user.click(screen.getByRole("button", { name: /Commit 1 Valid Row/i }));
    expect(
      await screen.findByRole("dialog", { name: /Confirm Atomic Ledger Import/i }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Confirm Atomic Ledger Import/i }),
      ).not.toBeInTheDocument();
    });
  });

  it("handles Export Universal CSV click, 413/415 preview errors, and adminConsentRequired guardrail banner", async () => {
    const user = userEvent.setup();
    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:vestra-test");
    const revokeObjectUrlSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response("executed_at,account_name\n", {
          status: 200,
          headers: { "Content-Type": "text/csv; charset=utf-8" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "FILE_TOO_LARGE",
            detail: "File exceeds the maximum allowed upload size of 10 MB.",
            status: 413,
          }),
          {
            status: 413,
            headers: { "Content-Type": "application/problem+json" },
          },
        ),
      );

    render(
      <PrivacyProvider>
        <CsvImportExportView />
      </PrivacyProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: /Export Universal CSV \(OWASP Safe\)/i }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/export/csv", { method: "GET" }));
    expect(
      await screen.findByText(/Generated vestra-universal-export-/i),
    ).toBeInTheDocument();
    expect(createObjectUrlSpy).toHaveBeenCalled();
    expect(anchorClickSpy).toHaveBeenCalled();
    expect(revokeObjectUrlSpy).toHaveBeenCalled();

    const fileInput = screen.getByLabelText(/Upload CSV or XLSX file/i);
    await user.upload(
      fileInput,
      new File(["huge"], "huge.csv", { type: "text/csv" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(/FILE_TOO_LARGE/i);

    cleanup();

    render(
      <PrivacyProvider>
        <CsvImportExportView adminConsentRequired={true} />
      </PrivacyProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/403 ADMIN_CONSENT_REQUIRED/i);
    expect(
      screen.getByRole("button", { name: /Export Universal CSV \(OWASP Safe\)/i }),
    ).toBeDisabled();
  });
});
