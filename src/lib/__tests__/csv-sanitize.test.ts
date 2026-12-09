import { describe, expect, it } from "vitest";
import {
  escapeCsvField,
  neutralizeCsvCell,
  stringifyCsvRow,
  unescapeCsvCell,
} from "@/lib/csv-sanitize";

describe("OWASP CSV formula neutralization & lossless round-trip (AC-16)", () => {
  it("neutralizes all dangerous leading formula prefixes (=, +, -, @, tab, cr)", () => {
    const payloads = [
      "=HYPERLINK(\"http://evil.example\",\"click\")",
      "=CMD|'/C calc'!A0",
      "+cmd|' /C calc'!A0",
      "-cmd|' /C calc'!A0",
      "@SUM(1+1)*cmd|' /C calc'!A0",
      "\t=1+1",
      "\r=1+1",
    ];

    for (const payload of payloads) {
      const neutralized = neutralizeCsvCell(payload);
      expect(neutralized.startsWith("'")).toBe(true);
      expect(neutralized).toBe(`'${payload}`);
      expect(unescapeCsvCell(neutralized)).toBe(payload);
    }
  });

  it("does not alter safe strings or legitimate leading apostrophes followed by normal text", () => {
    expect(neutralizeCsvCell("XTB IKE Account")).toBe("XTB IKE Account");
    expect(neutralizeCsvCell("'O'Connor")).toBe("'O'Connor");
    expect(unescapeCsvCell("'O'Connor")).toBe("'O'Connor");
    expect(unescapeCsvCell("Normal note")).toBe("Normal note");
  });

  it("neutralizes and RFC-4180 quotes CSV fields cleanly", () => {
    const row = stringifyCsvRow([
      "2026-06-15T10:00:00Z",
      "XTB",
      "BUY",
      "EUNL.DE",
      "1.50000000",
      "=HYPERLINK(\"http://evil\",\"note\")",
    ]);

    expect(row).toBe(
      '2026-06-15T10:00:00Z,XTB,BUY,EUNL.DE,1.50000000,"\'\=HYPERLINK(""http://evil"",""note"")"',
    );
    expect(escapeCsvField("plain")).toBe("plain");
    expect(escapeCsvField("a,b")).toBe('"a,b"');
  });
});
