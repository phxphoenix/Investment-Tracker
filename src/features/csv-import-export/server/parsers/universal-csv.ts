import type {
  BrokerParser,
  ImportRowError,
  ParsedLedgerCandidate,
} from "@/contracts/import-export";
import { unescapeCsvCell } from "@/lib/csv-sanitize";
import {
  buildValidatedCandidate,
  normalizeHeaderName,
  readCsvRows,
} from "./shared";

const HEADER_ALIASES: Record<string, string> = {
  executed_at: "executedAt",
  executedat: "executedAt",
  date: "executedAt",
  account_name: "accountName",
  accountname: "accountName",
  account: "accountName",
  type: "type",
  isin: "isin",
  ticker: "ticker",
  symbol: "ticker",
  mic: "mic",
  quantity: "quantity",
  qty: "quantity",
  unit_price: "unitPrice",
  unitprice: "unitPrice",
  price: "unitPrice",
  currency: "currency",
  ccy: "currency",
  fx_rate_to_pln: "fxRateToPln",
  fxratetopln: "fxRateToPln",
  fx_rate: "fxRateToPln",
  fx_source: "fxSource",
  fxsource: "fxSource",
  fee: "fee",
  commission: "fee",
  split_ratio: "splitRatio",
  splitratio: "splitRatio",
  notes: "notes",
  note: "notes",
  comment: "notes",
};

export class UniversalCsvParser implements BrokerParser {
  readonly preset = "UNIVERSAL_CSV" as const;

  async parse(
    fileBuffer: Buffer,
    filename: string,
  ): Promise<{
    detectedHeaders: string[];
    candidates: ParsedLedgerCandidate[];
    rowErrors: ImportRowError[];
  }> {
    void filename;
    const rows = readCsvRows(fileBuffer);
    if (rows.length === 0) {
      return {
        detectedHeaders: [],
        candidates: [],
        rowErrors: [{ lineNumber: 1, message: "CSV file contains no header row" }],
      };
    }

    const headerRow = rows[0]!;
    const detectedHeaders = headerRow.cells.map((c) => c.trim());
    const colIndex = new Map<string, number>();

    detectedHeaders.forEach((header, idx) => {
      const normalized = normalizeHeaderName(header);
      const canonical = HEADER_ALIASES[normalized];
      if (canonical && !colIndex.has(canonical)) {
        colIndex.set(canonical, idx);
      }
    });

    const getCell = (cells: string[], field: string): string => {
      const idx = colIndex.get(field);
      if (idx === undefined || idx >= cells.length) {
        return "";
      }
      return cells[idx] ?? "";
    };

    const candidates: ParsedLedgerCandidate[] = [];
    const rowErrors: ImportRowError[] = [];

    for (let i = 1; i < rows.length; i += 1) {
      const row = rows[i]!;
      if (row.cells.every((c) => c.trim() === "")) {
        continue;
      }

      const rawNotes = getCell(row.cells, "notes");
      const rawAccount = getCell(row.cells, "accountName");
      const rawTicker = getCell(row.cells, "ticker");
      const rawIsin = getCell(row.cells, "isin");
      const rawMic = getCell(row.cells, "mic");

      const result = buildValidatedCandidate({
        lineNumber: row.lineNumber,
        accountName: unescapeCsvCell(rawAccount).trim(),
        executedAtRaw: getCell(row.cells, "executedAt").trim(),
        typeRaw: getCell(row.cells, "type").trim(),
        isin: rawIsin ? unescapeCsvCell(rawIsin).trim() : undefined,
        ticker: unescapeCsvCell(rawTicker).trim(),
        mic: rawMic ? unescapeCsvCell(rawMic).trim() : undefined,
        quantityRaw: getCell(row.cells, "quantity").trim(),
        unitPriceRaw: getCell(row.cells, "unitPrice").trim(),
        currencyRaw: getCell(row.cells, "currency").trim(),
        fxRateToPlnRaw: getCell(row.cells, "fxRateToPln").trim(),
        fxSourceRaw: getCell(row.cells, "fxSource").trim(),
        feeRaw: getCell(row.cells, "fee").trim(),
        splitRatioRaw: getCell(row.cells, "splitRatio").trim(),
        notes: rawNotes !== "" ? unescapeCsvCell(rawNotes) : undefined,
      });

      if (result.error) {
        rowErrors.push(result.error);
      } else if (result.candidate) {
        candidates.push(result.candidate);
      }
    }

    return {
      detectedHeaders,
      candidates,
      rowErrors,
    };
  }
}
