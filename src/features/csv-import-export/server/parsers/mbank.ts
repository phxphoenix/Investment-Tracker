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
  type RawTableRow,
} from "./shared";

const MBANK_HEADER_ALIASES: Record<string, string> = {
  czas_transakcji: "executedAt",
  data_transakcji: "executedAt",
  data_zawarcia: "executedAt",
  data: "executedAt",
  executed_at: "executedAt",
  papier_wartosciowy: "ticker",
  papier: "ticker",
  walor: "ticker",
  symbol: "ticker",
  ticker: "ticker",
  isin: "isin",
  kod_isin: "isin",
  gielda: "mic",
  rynek: "mic",
  mic: "mic",
  kierunek: "type",
  k_s: "type",
  typ: "type",
  operacja: "type",
  rodzaj: "type",
  type: "type",
  liczba: "quantity",
  ilosc: "quantity",
  wolumen: "quantity",
  quantity: "quantity",
  kurs: "unitPrice",
  cena: "unitPrice",
  unit_price: "unitPrice",
  waluta: "currency",
  waluta_rozliczenia: "currency",
  currency: "currency",
  prowizja: "fee",
  oplata: "fee",
  fee: "fee",
  uwagi: "notes",
  komentarz: "notes",
  notes: "notes",
  rachunek: "accountName",
  konto: "accountName",
  account_name: "accountName",
};

const EXCHANGE_TO_MIC: Record<string, string> = {
  GPW: "XWAR",
  WAR: "XWAR",
  WSE: "XWAR",
  XWAR: "XWAR",
  XETRA: "XETR",
  ETR: "XETR",
  XETR: "XETR",
  NYSE: "XNYS",
  XNYS: "XNYS",
  NASDAQ: "XNAS",
  XNAS: "XNAS",
  LSE: "XLON",
  XLON: "XLON",
};

function mapMbankSide(raw: string): TransactionType | null {
  const norm = raw
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/Ł/g, "L");

  if (norm === "K" || norm === "KUPNO" || norm === "BUY") return "BUY";
  if (norm === "S" || norm === "SPRZEDAZ" || norm === "SELL") return "SELL";
  if (norm === "DYWIDENDA" || norm === "DIVIDEND") return "DIVIDEND";
  if (norm === "PODATEK" || norm === "WHT") return "WHT";
  if (norm === "PROWIZJA" || norm === "OPLATA" || norm === "FEE") return "FEE";
  if (norm === "SPLIT") return "SPLIT";
  return null;
}

function mapMbankMic(raw: string): string | undefined {
  const norm = raw.trim().toUpperCase();
  if (!norm) return undefined;
  return EXCHANGE_TO_MIC[norm] ?? norm;
}

function findHeaderRowIndex(rows: RawTableRow[]): number {
  const maxScan = Math.min(rows.length, 25);
  for (let i = 0; i < maxScan; i += 1) {
    const normalized = rows[i]!.cells.map((c) => normalizeHeaderName(c));
    const hasDate = normalized.some((h) =>
      ["czas_transakcji", "data_transakcji", "data_zawarcia", "data", "executed_at"].includes(
        h,
      ),
    );
    const hasPaperOrSide = normalized.some((h) =>
      ["papier_wartosciowy", "papier", "walor", "symbol", "ticker", "kierunek", "k_s"].includes(
        h,
      ),
    );
    if (hasDate && hasPaperOrSide) {
      return i;
    }
  }
  return 0;
}

export class MbankParser implements BrokerParser {
  readonly preset = "MBANK" as const;

  async parse(
    fileBuffer: Buffer,
    _filename: string,
    customMapping?: Record<string, string>,
  ): Promise<{
    detectedHeaders: string[];
    candidates: ParsedLedgerCandidate[];
    rowErrors: ImportRowError[];
  }> {
    void _filename;
    const rows = readCsvRows(fileBuffer);
    if (rows.length === 0) {
      return {
        detectedHeaders: [],
        candidates: [],
        rowErrors: [{ lineNumber: 1, message: "mBank CSV file contains no data rows" }],
      };
    }

    const headerIdx = findHeaderRowIndex(rows);
    const headerRow = rows[headerIdx]!;
    const detectedHeaders = headerRow.cells.map((c) => c.trim()).filter(Boolean);
    const colIndex = new Map<string, number>();

    headerRow.cells.forEach((cell, idx) => {
      const normalized = normalizeHeaderName(cell);
      const canonical = MBANK_HEADER_ALIASES[normalized];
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

    const hasCurrencyColumn = colIndex.has("currency");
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

      const rawSide = getCell(row.cells, "type");
      const mappedType = mapMbankSide(rawSide);
      if (!mappedType) {
        rowErrors.push({
          lineNumber: row.lineNumber,
          field: "type",
          message: `Unsupported mBank side/operation "${rawSide}" on line ${row.lineNumber}`,
        });
        continue;
      }

      const rawCurrency = getCell(row.cells, "currency");
      const currencyRaw = hasCurrencyColumn ? rawCurrency : "PLN";

      const result = buildValidatedCandidate({
        lineNumber: row.lineNumber,
        accountName: getCell(row.cells, "accountName") || "mBank",
        executedAtRaw: getCell(row.cells, "executedAt"),
        typeRaw: mappedType,
        isin: getCell(row.cells, "isin") || undefined,
        ticker: getCell(row.cells, "ticker"),
        mic: mapMbankMic(getCell(row.cells, "mic")),
        quantityRaw: getCell(row.cells, "quantity"),
        unitPriceRaw: getCell(row.cells, "unitPrice"),
        currencyRaw,
        feeRaw: getCell(row.cells, "fee") || "0",
        notes: getCell(row.cells, "notes") || undefined,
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
