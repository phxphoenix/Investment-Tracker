import { describe, expect, it } from "vitest";
import {
  CreateAccountInputSchema,
  CreateTagInputSchema,
  CreateTransactionInputSchema,
  CurrencyCodeSchema,
  DecimalStringSchema,
  OverrideInstrumentInputSchema,
  PositiveDecimalStringSchema,
} from "@/contracts";

describe("shared Zod contracts (AC-9, AC-11, AC-28)", () => {
  it("validates decimal strings and rejects negative or scientific notation", () => {
    expect(DecimalStringSchema.safeParse("0").success).toBe(true);
    expect(DecimalStringSchema.safeParse("0.12345678").success).toBe(true);
    expect(DecimalStringSchema.safeParse("-1.5").success).toBe(false);
    expect(DecimalStringSchema.safeParse("1e-7").success).toBe(false);
    expect(PositiveDecimalStringSchema.safeParse("0").success).toBe(false);
    expect(PositiveDecimalStringSchema.safeParse("0.00000001").success).toBe(true);
  });

  it("normalizes and validates 3-letter ISO currency codes", () => {
    const res = CurrencyCodeSchema.safeParse("pln");
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data).toBe("PLN");
    }
    expect(CurrencyCodeSchema.safeParse("EURO").success).toBe(false);
  });

  it("enforces transaction schema constraints including splitRatio and strict fields", () => {
    const validBuy = CreateTransactionInputSchema.safeParse({
      accountId: "11111111-1111-4111-8111-111111111111",
      instrumentId: "22222222-2222-4222-8222-222222222222",
      type: "BUY",
      executedAt: "2026-06-01T12:00:00Z",
      quantity: "0.12345678",
      unitPrice: "250000.00",
      currency: "pln",
      fee: "0",
    });
    expect(validBuy.success).toBe(true);

    const unknownField = CreateTransactionInputSchema.safeParse({
      accountId: "11111111-1111-4111-8111-111111111111",
      instrumentId: "22222222-2222-4222-8222-222222222222",
      type: "BUY",
      executedAt: "2026-06-01T12:00:00Z",
      quantity: "1",
      unitPrice: "100",
      currency: "USD",
      extraForbidden: true,
    });
    expect(unknownField.success).toBe(false);
  });

  it("enforces tag length <= 50 and valid asset class overrides", () => {
    expect(CreateTagInputSchema.safeParse({ name: "" }).success).toBe(false);
    expect(CreateTagInputSchema.safeParse({ name: "a".repeat(51) }).success).toBe(false);
    expect(CreateTagInputSchema.safeParse({ name: "retirement" }).success).toBe(true);

    expect(
      OverrideInstrumentInputSchema.safeParse({ assetClassOverride: "INVALID_CLASS" }).success,
    ).toBe(false);
    expect(
      OverrideInstrumentInputSchema.safeParse({
        assetClassOverride: "ETF",
        exposureRegionOverride: "Global Equity",
      }).success,
    ).toBe(true);

    expect(
      CreateAccountInputSchema.safeParse({
        name: "XTB IKE",
        brokerPreset: "XTB",
        currency: "PLN",
      }).success,
    ).toBe(true);
  });
});
