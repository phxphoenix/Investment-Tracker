import path from "node:path";
import type {
  BrokerParser,
  ImportRowError,
  ParsedLedgerCandidate,
} from "@/contracts/import-export";
import type { TransactionType } from "@/contracts/transactions";
import { unescapeCsvCell } from "@/lib/csv-sanitize";
import {
  buildValidatedCandidate,
  normalizeHeaderName,
  readCsvRows,
  readXlsxSheets,
  type RawTableRow,
} from "./shared";

const XTB_HEADER_ALIASES: Record<string, string> = {
  open_time: "executedAt",
  time: "executedAt",
  czas: "executedAt",
  executed_at: "executedAt",
  date: "executedAt",
  type: "type",
  typ: "type",
  symbol: "ticker",
  ticker: "ticker",
  instrument: "ticker",
  isin: "isin",
  mic: "mic",
  volume: "quantity",
  wolumen: "quantity",
  quantity: "quantity",
  open_price: "unitPrice",
  price: "unitPrice",
  cena: "unitPrice",
  currency: "currency",
  waluta: "currency",
  commission: "fee",
  fee: "fee",
  prowizja: "fee",
  amount: "amount",
  kwota: "amount",
  comment: "notes",
  komentarz: "notes",
  notes: "notes",
  account: "accountName",
  account_name: "accountName",
};

function mapXtbTransactionType(rawType: string, comment: string): TransactionType | null {
  const norm = rawType
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const normComment = comment.trim().toUpperCase();

  if (
    norm === "BUY" ||
    norm === "OPEN BUY" ||
    norm === "STOCK PURCHASE" ||
    norm === "STOCKS/ETF PURCHASE" ||
    norm === "KUPNO"
  ) {
    return "BUY";
  }
  if (
    norm === "SELL" ||
    norm === "CLOSE BUY" ||
    norm === "STOCK SALE" ||
    norm === "STOCKS/ETF SALE" ||
    norm === "SPRZEDAZ"
  ) {
    return "SELL";
  }
  if (norm === "DIVIDEND" || norm === "DIVIDENT" || norm === "DYWIDENDA") {
    return "DIVIDEND";
  }
  if (norm === "WHT" || norm === "WITHHOLDING TAX" || norm === "PODATEK U ZRODLA") {
    return "WHT";
  }
  if (norm === "FEE" || norm === "COMMISSION" || norm === "PROWIZJA" || norm === "OPLATA") {
    return "FEE";
  }
  if (norm === "SPLIT") {
    return "SPLIT";
  }
  if (normComment.startsWith("OPEN BUY")) {
    return "BUY";
  }
  if (normComment.startsWith("CLOSE BUY")) {
    return "SELL";
  }
  return null;
}

function parseQtyPriceFromComment(comment: string): {
  quantity?: string;
  unitPrice?: string;
} {
  // Matches XTB comments like "OPEN BUY 10 @ 96.40" or "CLOSE BUY 2.5/10 @ 174.20"
  const match =
    /(?:OPEN|CLOSE)?\s*(?:BUY|SELL)?\s*([\d.,]+)(?:\/[\d.,]+)?\s*@\s*([\d.,]+)/i.exec(
      comment,
    );
  if (!match) {
    return {};
  }
  return {
    quantity: match[1],
    unitPrice: match[2],
  };
}

function stripLeadingSign(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("-") ? trimmed.slice(1).trim() : trimmed;
}

function findHeaderRowIndex(rows: RawTableRow[]): number {
  const maxScan = Math.min(rows.length, 25);
  for (let i = 0; i < maxScan; i += 1) {
    const normalized = rows[i]!.cells.map((c) => normalizeHeaderName(c));
    const hasTime = normalized.some((h) =>
      ["open_time", "time", "czas", "executed_at", "date"].includes(h),
    );
    const hasSymbolOrType = normalized.some((h) =>
      ["symbol", "ticker", "type", "typ"].includes(h),
    );
    if (hasTime && hasSymbolOrType) {
      return i;
    }
  }
  return 0;
}

function selectXtbRows(
  sheets: Array<{ sheetName: string; rows: RawTableRow[] }>,
): RawTableRow[] {
  if (sheets.length === 0) {
    return [];
  }
  const preferredOrder = [
    "closed positions",
    "open positions",
    "cash operation history",
  ];
  for (const preferred of preferredOrder) {
    const match = sheets.find((s) =>
      s.sheetName.trim().toLowerCase().includes(preferred),
    );
    if (match && match.rows.length > 0) {
      return match.rows;
    }
  }
  return sheets[0]!.rows;
}

export class XtbParser implements BrokerParser {
  readonly preset = "XTB" as const;

  async parse(
    fileBuffer: Buffer,
    filename: string,
    customMapping?: Record<string, string>,
  ): Promise<{
    detectedHeaders: string[];
    candidates: ParsedLedgerCandidate[];
    rowErrors: ImportRowError[];
  }> {
    const ext = path.extname(filename).toLowerCase();
    const rows: RawTableRow[] =
      ext === ".xlsx"
        ? selectXtbRows(await readXlsxSheets(fileBuffer))
        : readCsvRows(fileBuffer);

    if (rows.length === 0) {
      return {
        detectedHeaders: [],
        candidates: [],
        rowErrors: [{ lineNumber: 1, message: "XTB file contains no data rows" }],
      };
    }

    const headerIdx = findHeaderRowIndex(rows);
    const headerRow = rows[headerIdx]!;
    const detectedHeaders = headerRow.cells.map((c) => c.trim()).filter(Boolean);
    const colIndex = new Map<string, number>();

    headerRow.cells.forEach((cell, idx) => {
      const normalized = normalizeHeaderName(cell);
      const canonical = XTB_HEADER_ALIASES[normalized];
      if (canonical && !colIndex.has(canonical)) {
        colIndex.set(canonical, idx);
      }
    });

    if (customMapping) {
      for (const [canonicalField, sourceHeader] of Object.entries(customMapping)) {
        const idx = headerRow.cells.findIndex(
          (h) => h.trim().toLowerCase() === sourceHeader.trim().toLowerCase(),
        );
        if (idx >= 0) {
          colIndex.set(canonicalField, idx);
        }
      }
    }

    const getCell = (cells: string[], field: string): string => {
      const idx = colIndex.get(field);
      if (idx === undefined || idx >= cells.length) {
        return "";
      }
      return unescapeCsvCell(cells[idx] ?? "").trim();
    };

    const candidates: ParsedLedgerCandidate[] = [];
    const rowErrors: ImportRowError[] = [];

    for (let i = headerIdx + 1; i < rows.length; i += 1) {
      const row = rows[i]!;
      if (row.cells.every((c) => c.trim() === "")) {
        continue;
      }

      const rawType = getCell(row.cells, "type");
      const comment = getCell(row.cells, "notes");
      const mappedType = mapXtbTransactionType(rawType, comment);

      if (!mappedType) {
        rowErrors.push({
          lineNumber: row.lineNumber,
          field: "type",
          message: `Unsupported XTB operation type "${rawType}" on line ${row.lineNumber}`,
        });
        continue;
      }

      let quantityRaw = getCell(row.cells, "quantity");
      let unitPriceRaw = getCell(row.cells, "unitPrice");
      const amountRaw = getCell(row.cells, "amount");
      const feeRaw = getCell(row.cells, "fee") || "0";

      if (!quantityRaw || !unitPriceRaw) {
        const fromComment = parseQtyPriceFromComment(comment);
        if (!quantityRaw && fromComment.quantity) {
          quantityRaw = fromComment.quantity;
        }
        if (!unitPriceRaw && fromComment.unitPrice) {
          unitPriceRaw = fromComment.unitPrice;
        }
      }

      // Cash operation rows (DIVIDEND / WHT / FEE) without explicit Volume/Price use Amount
      if (
        (!quantityRaw || !unitPriceRaw) &&
        (mappedType === "DIVIDEND" || mappedType === "WHT" || mappedType === "FEE") &&
        amountRaw
      ) {
        if (mappedType === "FEE") {
          quantityRaw = quantityRaw || "0";
          unitPriceRaw = unitPriceRaw || "0";
        } else {
          quantityRaw = quantityRaw || "1";
          unitPriceRaw = unitPriceRaw || stripLeadingSign(amountRaw);
        }
      }

      const effectiveFeeRaw =
        mappedType === "FEE" && feeRaw === "0" && amountRaw
          ? stripLeadingSign(amountRaw)
          : feeRaw;

      const result = buildValidatedCandidate({
        lineNumber: row.lineNumber,
        accountName: getCell(row.cells, "accountName") || "XTB",
        executedAtRaw: getCell(row.cells, "executedAt"),
        typeRaw: mappedType,
        isin: getCell(row.cells, "isin") || undefined,
        ticker: getCell(row.cells, "ticker"),
        mic: getCell(row.cells, "mic") || undefined,
        quantityRaw,
        unitPriceRaw,
        currencyRaw: getCell(row.cells, "currency"),
        feeRaw: effectiveFeeRaw,
        notes: comment || undefined,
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
