import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import { d } from "@/lib/decimal";
import {
  replayLedgerPositions,
  validateLedgerTimeline,
  valuatePosition,
  type LedgerTransactionInput,
} from "../wac-replay";

const ACC_XTB = "11111111-1111-4111-8111-111111111111";
const ACC_CRYPTO = "22222222-2222-4222-8222-222222222222";
const INST_BTC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INST_AAPL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INST_EUNL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INST_CDR = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

describe("WAC Ledger Replay Engine (AC-6, AC-7, AC-8, AC-9, AC-17, AC-18, AC-19, AC-28)", () => {
  it("computes 8-decimal multi-lot Weighted Average Cost including fees (AC-6, AC-28)", () => {
    const txs: LedgerTransactionInput[] = [
      {
        id: "tx-1",
        accountId: ACC_CRYPTO,
        instrumentId: INST_BTC,
        type: "BUY",
        executedAt: "2026-01-10T10:00:00Z",
        createdAt: "2026-01-10T10:00:01Z",
        quantity: "0.12345678",
        unitPrice: "250000.12345678",
        currency: "USD",
        fxRateToPln: "4.00000000",
        fee: "10.00000000",
      },
      {
        id: "tx-2",
        accountId: ACC_CRYPTO,
        instrumentId: INST_BTC,
        type: "BUY",
        executedAt: "2026-02-15T12:30:00Z",
        createdAt: "2026-02-15T12:30:01Z",
        quantity: "0.25000000",
        unitPrice: "260000.00000000",
        currency: "USD",
        fxRateToPln: "3.90000000",
        fee: "15.00000000",
      },
    ];

    const positions = replayLedgerPositions(txs);
    expect(positions).toHaveLength(1);
    const btc = positions[0]!;

    // 0.12345678 + 0.25000000 = 0.37345678
    expect(btc.heldQty.toFixed(8)).toBe("0.37345678");

    // Lot 1 native = 0.12345678 * 250000.12345678 + 10 = 30874.2102415780464684
    // Lot 2 native = 0.25 * 260000 + 15 = 65015
    const expectedCostNative = d("0.12345678")
      .times("250000.12345678")
      .plus("10")
      .plus(d("0.25").times("260000").plus("15"));
    const expectedCostPln = d("0.12345678")
      .times("250000.12345678")
      .plus("10")
      .times("4")
      .plus(d("0.25").times("260000").plus("15").times("3.9"));

    expect(btc.costBasisNative.toFixed(8)).toBe(expectedCostNative.toFixed(8));
    expect(btc.costBasisPln.toFixed(8)).toBe(expectedCostPln.toFixed(8));
    expect(btc.avgUnitCostNative.toFixed(8)).toBe(
      expectedCostNative.div("0.37345678").toFixed(8),
    );
    expect(btc.avgUnitCostPln.toFixed(8)).toBe(
      expectedCostPln.div("0.37345678").toFixed(8),
    );
  });

  it("handles 0.1 + 0.2 exact decimal fractional ETF shares with zero float drift (AC-6, AC-28)", () => {
    const txs: LedgerTransactionInput[] = [
      {
        id: "tx-a",
        accountId: ACC_XTB,
        instrumentId: INST_EUNL,
        type: "BUY",
        executedAt: "2026-01-02T09:00:00Z",
        quantity: "0.1",
        unitPrice: "100.00",
        currency: "EUR",
        fxRateToPln: "4.30",
        fee: "0",
      },
      {
        id: "tx-b",
        accountId: ACC_XTB,
        instrumentId: INST_EUNL,
        type: "BUY",
        executedAt: "2026-01-03T09:00:00Z",
        quantity: "0.2",
        unitPrice: "100.00",
        currency: "EUR",
        fxRateToPln: "4.30",
        fee: "0",
      },
    ];

    const [pos] = replayLedgerPositions(txs);
    expect(pos!.heldQty.toString()).toBe("0.3");
    expect(pos!.costBasisNative.toString()).toBe("30");
    expect(pos!.costBasisPln.toString()).toBe("129");
  });

  it("separates realized vs unrealized P&L and accumulates DIVIDEND, WHT, and FEE cashflows (AC-7, AC-17, AC-18, AC-19)", () => {
    const txs: LedgerTransactionInput[] = [
      {
        id: "tx-1",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "BUY",
        executedAt: "2026-01-10T14:30:00Z",
        quantity: "10",
        unitPrice: "100.00",
        currency: "USD",
        fxRateToPln: "4.00",
        fee: "0",
      },
      {
        id: "tx-2",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "SELL",
        executedAt: "2026-02-10T14:30:00Z",
        quantity: "4",
        unitPrice: "120.00",
        currency: "USD",
        fxRateToPln: "3.80",
        fee: "4.00",
      },
      {
        id: "tx-3",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "DIVIDEND",
        executedAt: "2026-03-01T10:00:00Z",
        quantity: "6",
        unitPrice: "2.00",
        currency: "USD",
        fxRateToPln: "3.90",
        fee: "0",
      },
      {
        id: "tx-4",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "WHT",
        executedAt: "2026-03-01T10:00:01Z",
        quantity: "1",
        unitPrice: "1.80",
        currency: "USD",
        fxRateToPln: "3.90",
        fee: "0",
      },
      {
        id: "tx-5",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "FEE",
        executedAt: "2026-03-05T10:00:00Z",
        quantity: "0",
        unitPrice: "0",
        currency: "USD",
        fxRateToPln: "4.00",
        fee: "1.50",
      },
    ];

    const [pos] = replayLedgerPositions(txs);
    expect(pos!.heldQty.toFixed(8)).toBe("6.00000000");
    // Remaining basis: 600 USD, 2400 PLN
    expect(pos!.costBasisNative.toFixed(2)).toBe("600.00");
    expect(pos!.costBasisPln.toFixed(2)).toBe("2400.00");

    // Realized SELL:
    // soldCostNative = 400, soldCostPln = 1600
    // proceedsNative = 4 * 120 - 4 = 476, proceedsPln = 476 * 3.80 = 1808.80
    // realizedCapitalPnlPln = 1808.80 - 1600 = 208.80
    // realizedPriceReturnPln = (476 - 400) * 3.80 = 288.80
    // realizedFxImpactPln = 400 * 3.80 - 1600 = -80.00
    // Identity: 288.80 + (-80.00) === 208.80
    expect(pos!.realizedCapitalPnlPln.toFixed(2)).toBe("208.80");
    expect(pos!.realizedPriceReturnPln.toFixed(2)).toBe("288.80");
    expect(pos!.realizedFxImpactPln.toFixed(2)).toBe("-80.00");
    expect(
      pos!.realizedPriceReturnPln
        .plus(pos!.realizedFxImpactPln)
        .equals(pos!.realizedCapitalPnlPln),
    ).toBe(true);

    // Cashflows: +12*3.90 (46.80) - 1.80*3.90 (7.02) - 1.50*4.00 (6.00) = 33.78 PLN
    expect(pos!.realizedCashflowPln.toFixed(2)).toBe("33.78");

    // Open 6 shares valued at 110 USD, FX 3.80
    const valuation = valuatePosition(pos!, "110.00", "3.80");
    // marketValueNative = 660 USD, marketValuePln = 2508.00 PLN
    // unrealizedTotalPln = 2508.00 - 2400.00 = 108.00
    // unrealizedPriceReturnPln = (660 - 600) * 3.80 = 228.00
    // unrealizedFxImpactPln = (600 * 3.80) - 2400.00 = -120.00
    // Identity: 228.00 + (-120.00) === 108.00
    expect(valuation.marketValueNative.toFixed(2)).toBe("660.00");
    expect(valuation.marketValuePln.toFixed(2)).toBe("2508.00");
    expect(valuation.unrealizedTotalPln.toFixed(2)).toBe("108.00");
    expect(valuation.unrealizedPriceReturnPln.toFixed(2)).toBe("228.00");
    expect(valuation.unrealizedFxImpactPln.toFixed(2)).toBe("-120.00");
    expect(
      valuation.unrealizedPriceReturnPln
        .plus(valuation.unrealizedFxImpactPln)
        .equals(valuation.unrealizedTotalPln),
    ).toBe(true);
  });

  it("preserves exact total cost basis across 4:1 forward split and 1:10 reverse split (AC-8)", () => {
    const forwardSplitTxs: LedgerTransactionInput[] = [
      {
        id: "tx-1",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "BUY",
        executedAt: "2026-01-05T10:00:00Z",
        quantity: "10",
        unitPrice: "100.00",
        currency: "USD",
        fxRateToPln: "4.00",
        fee: "0",
      },
      {
        id: "tx-2",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "SPLIT",
        executedAt: "2026-02-01T00:00:00Z",
        quantity: "0",
        unitPrice: "0",
        currency: "USD",
        fxRateToPln: "4.00",
        fee: "0",
        splitRatio: "4",
      },
    ];

    const [fwd] = replayLedgerPositions(forwardSplitTxs);
    expect(fwd!.heldQty.toFixed(8)).toBe("40.00000000");
    expect(fwd!.avgUnitCostNative.toFixed(2)).toBe("25.00");
    expect(fwd!.costBasisNative.toFixed(2)).toBe("1000.00");
    expect(fwd!.costBasisPln.toFixed(2)).toBe("4000.00");

    const reverseSplitTxs: LedgerTransactionInput[] = [
      ...forwardSplitTxs,
      {
        id: "tx-3",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "SPLIT",
        executedAt: "2026-03-01T00:00:00Z",
        quantity: "0",
        unitPrice: "0",
        currency: "USD",
        fxRateToPln: "4.00",
        fee: "0",
        splitRatio: "0.1",
      },
    ];

    const [rev] = replayLedgerPositions(reverseSplitTxs);
    expect(rev!.heldQty.toFixed(8)).toBe("4.00000000");
    expect(rev!.avgUnitCostNative.toFixed(2)).toBe("250.00");
    expect(rev!.costBasisNative.toFixed(2)).toBe("1000.00");
    expect(rev!.costBasisPln.toFixed(2)).toBe("4000.00");
  });

  it("rejects direct and retroactive chronological oversells with 422 INSUFFICIENT_HOLDINGS (AC-9)", () => {
    const directOversell: LedgerTransactionInput[] = [
      {
        id: "tx-1",
        accountId: ACC_XTB,
        instrumentId: INST_CDR,
        type: "BUY",
        executedAt: "2026-01-01T10:00:00Z",
        quantity: "5.0",
        unitPrice: "150.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
      {
        id: "tx-2",
        accountId: ACC_XTB,
        instrumentId: INST_CDR,
        type: "SELL",
        executedAt: "2026-01-02T10:00:00Z",
        quantity: "6.0",
        unitPrice: "160.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
    ];

    expect(() => validateLedgerTimeline(directOversell)).toThrowError(AppError);
    try {
      validateLedgerTimeline(directOversell);
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(422);
      expect((err as AppError).code).toBe("INSUFFICIENT_HOLDINGS");
    }

    // Retroactive backdated SELL makes subsequent SELL exceed available holdings
    const retroactiveOversell: LedgerTransactionInput[] = [
      {
        id: "tx-1",
        accountId: ACC_XTB,
        instrumentId: INST_CDR,
        type: "BUY",
        executedAt: "2026-01-01T10:00:00Z",
        quantity: "10",
        unitPrice: "150.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
      {
        id: "tx-3",
        accountId: ACC_XTB,
        instrumentId: INST_CDR,
        type: "SELL",
        executedAt: "2026-01-10T10:00:00Z",
        quantity: "6",
        unitPrice: "160.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
      {
        id: "tx-2-backdated",
        accountId: ACC_XTB,
        instrumentId: INST_CDR,
        type: "SELL",
        executedAt: "2026-01-05T10:00:00Z",
        quantity: "5",
        unitPrice: "155.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
    ];

    expect(() => validateLedgerTimeline(retroactiveOversell)).toThrowError(
      AppError,
    );
    try {
      validateLedgerTimeline(retroactiveOversell);
    } catch (err) {
      expect((err as AppError).status).toBe(422);
      expect((err as AppError).code).toBe("INSUFFICIENT_HOLDINGS");
    }
  });

  it("isolates WAC basis and oversell validation per logical account (AC-5, AC-9)", () => {
    const multiAccountTxs: LedgerTransactionInput[] = [
      {
        id: "tx-a1",
        accountId: ACC_XTB,
        instrumentId: INST_CDR,
        type: "BUY",
        executedAt: "2026-01-01T10:00:00Z",
        quantity: "10",
        unitPrice: "100.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
      {
        id: "tx-b1",
        accountId: ACC_CRYPTO,
        instrumentId: INST_CDR,
        type: "SELL",
        executedAt: "2026-01-02T10:00:00Z",
        quantity: "1",
        unitPrice: "110.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
    ];

    expect(() => validateLedgerTimeline(multiAccountTxs)).toThrowError(AppError);
  });

  it("clamps residual cost basis to exact zero after selling 100% of a position", () => {
    const fullExit: LedgerTransactionInput[] = [
      {
        id: "tx-1",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "BUY",
        executedAt: "2026-01-01T10:00:00Z",
        quantity: "3",
        unitPrice: "100.00",
        currency: "USD",
        fxRateToPln: "4.00",
        fee: "0",
      },
      {
        id: "tx-2",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "SELL",
        executedAt: "2026-01-02T10:00:00Z",
        quantity: "1",
        unitPrice: "110.00",
        currency: "USD",
        fxRateToPln: "4.00",
        fee: "0",
      },
      {
        id: "tx-3",
        accountId: ACC_XTB,
        instrumentId: INST_AAPL,
        type: "SELL",
        executedAt: "2026-01-03T10:00:00Z",
        quantity: "2",
        unitPrice: "120.00",
        currency: "USD",
        fxRateToPln: "4.00",
        fee: "0",
      },
    ];

    const [pos] = replayLedgerPositions(fullExit);
    expect(pos!.heldQty.isZero()).toBe(true);
    expect(pos!.costBasisNative.isZero()).toBe(true);
    expect(pos!.costBasisPln.isZero()).toBe(true);
  });

  it("rejects BUY deletion leaving an orphaned SELL and invalid negative/missing inputs with 422 (AC-9)", () => {
    const buyThenSell: LedgerTransactionInput[] = [
      {
        id: "tx-buy",
        accountId: ACC_XTB,
        instrumentId: INST_CDR,
        type: "BUY",
        executedAt: "2026-01-01T10:00:00Z",
        quantity: "5",
        unitPrice: "100.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
      {
        id: "tx-sell",
        accountId: ACC_XTB,
        instrumentId: INST_CDR,
        type: "SELL",
        executedAt: "2026-01-10T10:00:00Z",
        quantity: "5",
        unitPrice: "120.00",
        currency: "PLN",
        fxRateToPln: "1.00",
        fee: "0",
      },
    ];
    expect(() => validateLedgerTimeline(buyThenSell)).not.toThrow();

    // Deleting the initial BUY causes the remaining SELL to fail validation
    const afterBuyDeletion = buyThenSell.filter((tx) => tx.id !== "tx-buy");
    expect(() => validateLedgerTimeline(afterBuyDeletion)).toThrowError(AppError);

    // Negative quantity fails with 422 VALIDATION_ERROR
    try {
      replayLedgerPositions([
        {
          id: "tx-neg",
          accountId: ACC_XTB,
          instrumentId: INST_CDR,
          type: "BUY",
          executedAt: "2026-01-01T10:00:00Z",
          quantity: "-1",
          unitPrice: "100.00",
          currency: "PLN",
          fxRateToPln: "1.00",
          fee: "0",
        },
      ]);
      expect.unreachable("Expected validation error");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(422);
      expect((err as AppError).code).toBe("VALIDATION_ERROR");
    }
  });
});
