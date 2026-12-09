import { describe, expect, it } from "vitest";
import {
  Decimal,
  addDecimals,
  d,
  divDecimals,
  formatFixed8,
  formatMoney2,
  mulDecimals,
  subDecimals,
  sumDecimals,
} from "@/lib/decimal";

describe("decimal fixed-point arithmetic (AC-28)", () => {
  it("avoids IEEE 754 binary floating-point drift on 0.1 + 0.2", () => {
    expect(addDecimals("0.1", "0.2")).toBe("0.3");
    expect(d("0.1").plus(d("0.2")).equals(d("0.3"))).toBe(true);
    expect(subDecimals("0.3", "0.1")).toBe("0.2");
  });

  it("preserves 8-decimal cryptocurrency and fractional share precision", () => {
    const qty = sumDecimals(["0.12345678", "0.25000000"]);
    expect(qty).toBe("0.37345678");
    expect(formatFixed8(qty)).toBe("0.37345678");

    const lot1Cost = mulDecimals("0.12345678", "250000.12345678");
    const lot2Cost = mulDecimals("0.25000000", "260000.00000000");
    const totalCost = addDecimals(lot1Cost, lot2Cost);
    const avgUnitCost = divDecimals(totalCost, qty);

    expect(new Decimal(avgUnitCost).toFixed(8)).toBe("256694.25586965");
    expect(new Decimal(avgUnitCost).times(qty).toFixed(8)).toBe("95864.21024158");
    expect(new Decimal(avgUnitCost).times(qty).toFixed(8)).toBe(
      new Decimal(totalCost).toFixed(8),
    );
  });

  it("handles 4:1 and 1:10 split invariance without precision loss", () => {
    const initialQty = "10.00000000";
    const initialCost = "1000.00000000";
    const postSplitQty = mulDecimals(initialQty, "4");
    const unitCost = divDecimals(initialCost, postSplitQty);

    expect(formatFixed8(postSplitQty)).toBe("40.00000000");
    expect(formatMoney2(unitCost)).toBe("25.00");

    const reverseSplitQty = mulDecimals("100.00000000", "0.1");
    expect(formatFixed8(reverseSplitQty)).toBe("10.00000000");
  });

  it("rejects non-numeric, NaN, Infinity, or negative when strict validation is requested", () => {
    expect(() => d("not-a-number")).toThrow();
    expect(() => d("Infinity")).toThrow();
    expect(() => d("NaN")).toThrow();
    expect(() => divDecimals("10", "0")).toThrow();
  });
});
