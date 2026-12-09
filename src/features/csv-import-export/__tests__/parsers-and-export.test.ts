import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import type { TransactionDto } from "@/contracts/transactions";
import { computeCanonicalDedupHash } from "@/features/csv-import-export/server/dedup";
import { formatTransactionsAsUniversalCsv } from "@/features/csv-import-export/server/export-csv";
import {
  CustomMappingParser,
  MbankParser,
  UniversalCsvParser,
  XtbParser,
  getBrokerParser,
} from "@/features/csv-import-export/server/parsers";
import { validateImportUpload } from "@/features/csv-import-export/server/upload-guard";

describe("CSV/XLSX Parsers, Universal Round-Trip & Formula Neutralization (AC-12, AC-13, AC-14, AC-15, AC-16, AC-28)", () => {
  it("round-trips all 6 MVP transaction types and OWASP formula payloads losslessly via Universal CSV (AC-12, AC-16, AC-28)", async () => {
    const sampleTransactions: TransactionDto[] = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        accountName: "=XTB_IKE",
        instrumentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        ticker: "BTC-USD",
        mic: "CRYPTO",
        isin: null,
        instrumentName: "Bitcoin",
        type: "BUY",
        executedAt: "2026-01-10T09:15:30.000Z",
        quantity: "0.12345678",
        unitPrice: "95123.45000000",
        currency: "USD",
        fxRateToPln: "4.01234567",
        fxSource: "NBP_TABLE_A",
        fee: "1.25000000",
        splitRatio: null,
        notes: '=HYPERLINK("http://evil.example","click")',
        createdAt: "2026-01-10T09:16:00.000Z",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        accountName: "XTB",
        instrumentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        ticker: "AAPL",
        mic: "XNAS",
        isin: "US0378331005",
        instrumentName: "Apple Inc.",
        type: "SELL",
        executedAt: "2026-02-14T15:30:00.000Z",
        quantity: "4.50000000",
        unitPrice: "220.10000000",
        currency: "USD",
        fxRateToPln: "3.98000000",
        fxSource: "NBP_CARRY_FORWARD",
        fee: "0.00000000",
        splitRatio: null,
        notes: "+cmd|' /C calc'!A0",
        createdAt: "2026-02-14T15:31:00.000Z",
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        accountName: "XTB",
        instrumentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        ticker: "AAPL",
        mic: "XNAS",
        isin: "US0378331005",
        instrumentName: "Apple Inc.",
        type: "DIVIDEND",
        executedAt: "2026-03-01T12:00:00.000Z",
        quantity: "10.00000000",
        unitPrice: "0.25000000",
        currency: "USD",
        fxRateToPln: "3.95000000",
        fxSource: "NBP_TABLE_A",
        fee: "0.00000000",
        splitRatio: null,
        notes: "-cmd|' /C calc'!A0",
        createdAt: "2026-03-01T12:01:00.000Z",
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        accountName: "XTB",
        instrumentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        ticker: "AAPL",
        mic: "XNAS",
        isin: "US0378331005",
        instrumentName: "Apple Inc.",
        type: "WHT",
        executedAt: "2026-03-01T12:00:05.000Z",
        quantity: "1.00000000",
        unitPrice: "0.37500000",
        currency: "USD",
        fxRateToPln: "3.95000000",
        fxSource: "NBP_TABLE_A",
        fee: "0.00000000",
        splitRatio: null,
        notes: "@SUM(1+1)*cmd",
        createdAt: "2026-03-01T12:01:05.000Z",
      },
      {
        id: "55555555-5555-4555-8555-555555555555",
        accountId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        accountName: "mBank IKE",
        instrumentId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        ticker: "CDR.WA",
        mic: "XWAR",
        isin: "PLOPTTC00011",
        instrumentName: "CD PROJEKT S.A.",
        type: "FEE",
        executedAt: "2026-04-02T08:00:00.000Z",
        quantity: "0.00000000",
        unitPrice: "0.00000000",
        currency: "PLN",
        fxRateToPln: "1.00000000",
        fxSource: "IDENTITY_PLN",
        fee: "14.99000000",
        splitRatio: null,
        notes: "\t=1+1 custody fee",
        createdAt: "2026-04-02T08:01:00.000Z",
      },
      {
        id: "66666666-6666-4666-8666-666666666666",
        accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        accountName: "XTB",
        instrumentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        ticker: "AAPL",
        mic: "XNAS",
        isin: "US0378331005",
        instrumentName: "Apple Inc.",
        type: "SPLIT",
        executedAt: "2026-05-01T00:00:00.000Z",
        quantity: "0.00000000",
        unitPrice: "0.00000000",
        currency: "USD",
        fxRateToPln: "4.00000000",
        fxSource: "MANUAL",
        fee: "0.00000000",
        splitRatio: "4.00000000",
        notes: "\r=CMD|'/C calc'!A0",
        createdAt: "2026-05-01T00:01:00.000Z",
      },
    ];

    const csvText = formatTransactionsAsUniversalCsv(sampleTransactions);

    // Every formula-trigger cell must be neutralized in the raw CSV string (AC-16)
    expect(csvText).toContain("'=XTB_IKE");
    expect(csvText).toContain("'=HYPERLINK(\"\"http://evil.example\"\",\"\"click\"\")");
    expect(csvText).toContain("'+cmd|' /C calc'!A0");
    expect(csvText).toContain("'-cmd|' /C calc'!A0");
    expect(csvText).toContain("'@SUM(1+1)*cmd");
    expect(csvText).toContain("'\t=1+1 custody fee");
    expect(csvText).toContain("'\r=CMD|'/C calc'!A0");

    // Re-import must restore all 6 transactions losslessly including unescaped strings & 8-decimal precision
    const parser = new UniversalCsvParser();
    const parsed = await parser.parse(
      Buffer.from(csvText, "utf8"),
      "vestra-universal-export-2026-12-09.csv",
    );

    expect(parsed.rowErrors).toHaveLength(0);
    expect(parsed.candidates).toHaveLength(6);

    for (let i = 0; i < sampleTransactions.length; i += 1) {
      const original = sampleTransactions[i]!;
      const restored = parsed.candidates[i]!;
      expect(restored.accountName).toBe(original.accountName);
      expect(restored.executedAt).toBe(original.executedAt);
      expect(restored.type).toBe(original.type);
      expect(restored.ticker).toBe(original.ticker);
      expect(restored.mic).toBe(original.mic);
      expect(restored.isin ?? undefined).toBe(original.isin ?? undefined);
      expect(restored.quantity).toBe(original.quantity);
      expect(restored.unitPrice).toBe(original.unitPrice);
      expect(restored.currency).toBe(original.currency);
      expect(restored.fxRateToPln).toBe(original.fxRateToPln);
      expect(restored.fxSource).toBe(original.fxSource);
      expect(restored.fee).toBe(original.fee);
      expect(restored.splitRatio ?? undefined).toBe(original.splitRatio ?? undefined);
      expect(restored.notes).toBe(original.notes);
    }
  });

  it("parses XTB .xlsx workbooks via exceljs and XTB .csv files via csv-parse (AC-13)", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Closed Positions");
    sheet.addRow(["Account", "Vestra XTB Demo"]);
    sheet.addRow([]);
    sheet.addRow([
      "Open time",
      "Type",
      "Symbol",
      "ISIN",
      "Volume",
      "Open price",
      "Currency",
      "Commission",
      "Comment",
    ]);
    sheet.addRow([
      new Date("2026-07-04T10:15:00.000Z"),
      "BUY",
      "EUNL.DE",
      "IE00B4L5Y983",
      10,
      96.4,
      "EUR",
      2.5,
      "OPEN BUY 10 @ 96.40",
    ]);
    sheet.addRow([
      "2026-07-12 14:30:00",
      "DIVIDEND",
      "AAPL",
      "US0378331005",
      52,
      0.25,
      "USD",
      0,
      "Quarterly dividend",
    ]);

    const xlsxArrayBuffer = await workbook.xlsx.writeBuffer();
    const xtbParser = getBrokerParser("XTB");
    expect(xtbParser).toBeInstanceOf(XtbParser);

    const xlsxResult = await xtbParser.parse(
      Buffer.from(xlsxArrayBuffer),
      "xtb_statement_2026_q3.xlsx",
    );

    expect(xlsxResult.rowErrors).toHaveLength(0);
    expect(xlsxResult.candidates).toHaveLength(2);
    expect(xlsxResult.candidates[0]).toMatchObject({
      lineNumber: 4,
      accountName: "XTB",
      type: "BUY",
      ticker: "EUNL.DE",
      isin: "IE00B4L5Y983",
      quantity: "10.00000000",
      unitPrice: "96.40000000",
      currency: "EUR",
      fee: "2.50000000",
    });
    expect(xlsxResult.candidates[1]).toMatchObject({
      lineNumber: 5,
      type: "DIVIDEND",
      ticker: "AAPL",
      quantity: "52.00000000",
      unitPrice: "0.25000000",
      currency: "USD",
    });

    const xtbCsv = [
      "ID;Type;Time;Symbol;Comment;Amount;Currency",
      "101;Stock purchase;04.07.2026 10:15:00;EUNL.DE;OPEN BUY 10 @ 96.40;-964.00;EUR",
      "102;Withholding Tax;12.07.2026 14:30:05;AAPL;WHT 15%;-1.95;USD",
    ].join("\n");

    const csvResult = await xtbParser.parse(
      Buffer.from(xtbCsv, "utf8"),
      "xtb_cash_ops.csv",
    );
    expect(csvResult.rowErrors).toHaveLength(0);
    expect(csvResult.candidates).toHaveLength(2);
    expect(csvResult.candidates[0]).toMatchObject({
      type: "BUY",
      ticker: "EUNL.DE",
      quantity: "10.00000000",
      unitPrice: "96.40000000",
      currency: "EUR",
    });
    expect(csvResult.candidates[1]).toMatchObject({
      type: "WHT",
      ticker: "AAPL",
      quantity: "1.00000000",
      unitPrice: "1.95000000",
      currency: "USD",
    });
  });

  it("parses mBank .csv exports with semicolon/comma delimiters and Polish decimal commas (AC-13)", async () => {
    const mbankCsv = [
      "Historia operacji eMakler",
      "Data transakcji;Papier wartościowy;ISIN;Giełda;Kierunek;Liczba;Kurs;Waluta;Prowizja",
      "2026-06-18 11:02:00;CDR.WA;PLOPTTC00011;GPW;K;5;174,20;PLN;5,00",
      "2026-07-02 09:30:00;EUNL.DE;IE00B4L5Y983;XETRA;S;2,5;1 012,45;EUR;12,30",
    ].join("\n");

    const parser = getBrokerParser("MBANK");
    expect(parser).toBeInstanceOf(MbankParser);

    const parsed = await parser.parse(Buffer.from(mbankCsv, "utf8"), "mbank_emakler.csv");
    expect(parsed.rowErrors).toHaveLength(0);
    expect(parsed.candidates).toHaveLength(2);
    expect(parsed.candidates[0]).toMatchObject({
      lineNumber: 3,
      accountName: "mBank",
      type: "BUY",
      ticker: "CDR.WA",
      mic: "XWAR",
      isin: "PLOPTTC00011",
      quantity: "5.00000000",
      unitPrice: "174.20000000",
      currency: "PLN",
      fee: "5.00000000",
    });
    expect(parsed.candidates[1]).toMatchObject({
      lineNumber: 4,
      type: "SELL",
      ticker: "EUNL.DE",
      mic: "XETR",
      quantity: "2.50000000",
      unitPrice: "1012.45000000",
      currency: "EUR",
      fee: "12.30000000",
    });
  });

  it("supports CUSTOM_MAPPING interactive column mapper across arbitrary headers (AC-13)", async () => {
    const customCsv = [
      "Trade Date,Broker Wallet,Action,Asset Code,Units,Exec Price,CCY,Broker Fee",
      "2026-08-05T14:00:00Z,Interactive Brokers,BUY,MSFT,3.25,420.50,USD,1.00",
    ].join("\n");

    const parser = getBrokerParser("CUSTOM_MAPPING");
    expect(parser).toBeInstanceOf(CustomMappingParser);

    const parsed = await parser.parse(Buffer.from(customCsv, "utf8"), "custom.csv", {
      executedAt: "Trade Date",
      accountName: "Broker Wallet",
      type: "Action",
      ticker: "Asset Code",
      quantity: "Units",
      unitPrice: "Exec Price",
      currency: "CCY",
      fee: "Broker Fee",
    });

    expect(parsed.detectedHeaders).toEqual([
      "Trade Date",
      "Broker Wallet",
      "Action",
      "Asset Code",
      "Units",
      "Exec Price",
      "CCY",
      "Broker Fee",
    ]);
    expect(parsed.rowErrors).toHaveLength(0);
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.candidates[0]).toMatchObject({
      accountName: "Interactive Brokers",
      type: "BUY",
      ticker: "MSFT",
      quantity: "3.25000000",
      unitPrice: "420.50000000",
      currency: "USD",
      fee: "1.00000000",
    });
  });

  it("reports line numbers and clear reasons on partial invalid rows without aborting valid rows (AC-15)", async () => {
    const mixedCsv = [
      "executed_at,account_name,type,isin,ticker,mic,quantity,unit_price,currency,fx_rate_to_pln,fx_source,fee,split_ratio,notes",
      "2026-07-04T10:15:00Z,XTB,BUY,IE00B4L5Y983,EUNL.DE,XETR,10,96.40,EUR,4.28,NBP_TABLE_A,0,,Valid row",
      "not-a-date,XTB,BUY,US0378331005,AAPL,XNAS,5,220.00,USD,4.00,MANUAL,0,,Bad date",
      "2026-08-01T09:05:00Z,XTB,BUY,US0378331005,AAPL,XNAS,abc,220.00,USD,4.00,MANUAL,0,,Bad qty",
      "2026-08-15T16:40:00Z,XTB,SELL,,BTC-USD,CRYPTO,0.05,21400,XXX,4.00,MANUAL,0,,Bad ccy",
    ].join("\n");

    const parser = new UniversalCsvParser();
    const parsed = await parser.parse(Buffer.from(mixedCsv, "utf8"), "mixed.csv");

    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.candidates[0]?.lineNumber).toBe(2);
    expect(parsed.rowErrors).toHaveLength(3);
    expect(parsed.rowErrors.map((e) => e.lineNumber)).toEqual([3, 4, 5]);
    expect(parsed.rowErrors[0]?.field).toBe("executedAt");
    expect(parsed.rowErrors[1]?.field).toBe("quantity");
    expect(parsed.rowErrors[2]?.field).toBe("currency");
  });

  it("computes deterministic SHA-256 canonical dedup hashes regardless of trailing decimal zeroes or casing (AC-14)", () => {
    const hashA = computeCanonicalDedupHash({
      executedAt: "2026-06-18T11:02:00.000Z",
      accountName: " XTB ",
      type: "BUY",
      ticker: "cdr.wa",
      quantity: "5",
      unitPrice: "174.2",
      currency: "pln",
      fee: "0",
    });

    const hashB = computeCanonicalDedupHash({
      executedAt: "2026-06-18T13:02:00+02:00",
      accountName: "xtb",
      type: "BUY",
      ticker: "CDR.WA",
      quantity: "5.00000000",
      unitPrice: "174.20000000",
      currency: "PLN",
      fee: "0.00000000",
    });

    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it("enforces 10 MB upload limit (413) and strict extension/MIME/magic-byte validation (415) (AC-15)", () => {
    const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41);
    expect(() =>
      validateImportUpload({
        filename: "large.csv",
        mimeType: "text/csv",
        buffer: oversized,
        preset: "UNIVERSAL_CSV",
      }),
    ).toThrowError(/10 MB/i);

    expect(() =>
      validateImportUpload({
        filename: "payload.exe",
        mimeType: "application/x-msdownload",
        buffer: Buffer.from("MZ", "utf8"),
        preset: "UNIVERSAL_CSV",
      }),
    ).toThrowError(/Unsupported file/i);

    expect(() =>
      validateImportUpload({
        filename: "fake.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: Buffer.from("not-a-zip-archive", "utf8"),
        preset: "XTB",
      }),
    ).toThrowError(/XLSX/i);

    const prevFlag = process.env.FF_BROKER_XLSX_IMPORT;
    process.env.FF_BROKER_XLSX_IMPORT = "false";
    try {
      const zipStub = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]);
      expect(() =>
        validateImportUpload({
          filename: "xtb.xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: zipStub,
          preset: "XTB",
        }),
      ).toThrowError(/disabled/i);
    } finally {
      if (prevFlag === undefined) {
        delete process.env.FF_BROKER_XLSX_IMPORT;
      } else {
        process.env.FF_BROKER_XLSX_IMPORT = prevFlag;
      }
    }
  });

  it("parses mBank comma-delimited CSV with quoted Polish decimal commas and extracts ExcelJS formula results strictly as data", async () => {
    const mbankCommaCsv = [
      'Data transakcji,Papier wartościowy,Giełda,Kierunek,Liczba,Kurs,Waluta,Prowizja',
      '2026-06-18 11:02:00,PKO.WA,GPW,K,10,"58,40",PLN,"4,90"',
    ].join("\n");

    const mbankParser = new MbankParser();
    const mbankRes = await mbankParser.parse(
      Buffer.from(mbankCommaCsv, "utf8"),
      "mbank_comma.csv",
    );
    expect(mbankRes.rowErrors).toHaveLength(0);
    expect(mbankRes.candidates[0]).toMatchObject({
      ticker: "PKO.WA",
      mic: "XWAR",
      quantity: "10.00000000",
      unitPrice: "58.40000000",
      fee: "4.90000000",
    });

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Open Positions");
    ws.addRow(["Open time", "Type", "Symbol", "Volume", "Open price", "Currency"]);
    ws.addRow([
      "2026-09-01 10:00:00",
      "BUY",
      "MSFT",
      { formula: "1+1", result: 2 },
      { formula: "400+20.5", result: 420.5 },
      "USD",
    ]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const xtbRes = await new XtbParser().parse(buf, "xtb_formula.xlsx");
    expect(xtbRes.rowErrors).toHaveLength(0);
    expect(xtbRes.candidates[0]).toMatchObject({
      ticker: "MSFT",
      quantity: "2.00000000",
      unitPrice: "420.50000000",
      currency: "USD",
    });
  });

  it("rejects .xlsx ZIP archives whose central directory uncompressed size exceeds 50 MB before ExcelJS load", () => {
    const fileName = Buffer.from("xl/worksheets/sheet1.xml", "utf8");
    const localHeader = Buffer.alloc(30 + fileName.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(fileName.length, 26);
    fileName.copy(localHeader, 30);

    const cdHeader = Buffer.alloc(46 + fileName.length);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt32LE(60 * 1024 * 1024, 24); // 60 MB uncompressed size
    cdHeader.writeUInt16LE(fileName.length, 28);
    fileName.copy(cdHeader, 46);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdHeader.length, 12);
    eocd.writeUInt32LE(localHeader.length, 16);

    const zipBombBuffer = Buffer.concat([localHeader, cdHeader, eocd]);

    expect(() =>
      validateImportUpload({
        filename: "zipbomb.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: zipBombBuffer,
        preset: "XTB",
      }),
    ).toThrowError(/50 MB/i);
  });
});
