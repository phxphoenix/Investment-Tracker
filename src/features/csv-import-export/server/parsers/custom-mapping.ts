import path from "node:path";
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
  readXlsxSheets,
  type RawTableRow,
} from "./shared";

const DEFAULT_CUSTOM_ALIASES: Record<string, string[]> = {
  executedAt: ["executed_at", "executedat", "date", "open_time", "time", "data_transakcji"],
  accountName: ["account_name", "accountname", "account", "broker", "wallet", "rachunek"],
  type: ["type", "side", "action", "kierunek"],
  isin: ["isin"],
  ticker: ["ticker", "symbol", "asset", "asset_code", "papier"],
  mic: ["mic", "exchange", "gielda"],
  quantity: ["quantity", "qty", "units", "volume", "liczba"],
  unitPrice: ["unit_price", "unitprice", "price", "open_price", "kurs"],
  currency: ["currency", "ccy", "waluta"],
  fxRateToPln: ["fx_rate_to_pln", "fx_rate", "fx"],
  fee: ["fee", "commission", "prowizja"],
  splitRatio: ["split_ratio", "splitratio"],
  notes: ["notes", "note", "comment", "uwagi"],
};

export class CustomMappingParser implements BrokerParser {
  readonly preset = "CUSTOM_MAPPING" as const;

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
        ? (await readXlsxSheets(fileBuffer))[0]?.rows ?? []
        : readCsvRows(fileBuffer);

    if (rows.length === 0) {
      return {
        detectedHeaders: [],
        candidates: [],
        rowErrors: [{ lineNumber: 1, message: "File contains no header row" }],
      };
    }

    const headerRow = rows[0]!;
    const detectedHeaders = headerRow.cells.map((c) => c.trim()).filter(Boolean);
    const colIndex = new Map<string, number>();

    // Apply explicit custom mapping first (canonicalField -> sourceHeader)
    if (customMapping) {
      for (const [canonicalField, sourceHeader] of Object.entries(customMapping)) {
        if (!sourceHeader?.trim()) continue;
        const idx = headerRow.cells.findIndex(
          (h) => h.trim().toLowerCase() === sourceHeader.trim().toLowerCase(),
        );
        if (idx >= 0) {
          colIndex.set(canonicalField, idx);
        }
      }
    }

    // Auto-fill any unmapped canonical fields using alias fallback
    const normalizedHeaders = headerRow.cells.map((c) => normalizeHeaderName(c));
    for (const [canonicalField, aliases] of Object.entries(DEFAULT_CUSTOM_ALIASES)) {
      if (colIndex.has(canonicalField)) continue;
      const idx = normalizedHeaders.findIndex((h) => aliases.includes(h));
      if (idx >= 0) {
        colIndex.set(canonicalField, idx);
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

    for (let i = 1; i < rows.length; i += 1) {
      const row = rows[i]!;
      if (row.cells.every((c) => c.trim() === "")) {
        continue;
      }

      const result = buildValidatedCandidate({
        lineNumber: row.lineNumber,
        accountName: getCell(row.cells, "accountName") || "Imported",
        executedAtRaw: getCell(row.cells, "executedAt"),
        typeRaw: getCell(row.cells, "type"),
        isin: getCell(row.cells, "isin") || undefined,
        ticker: getCell(row.cells, "ticker"),
        mic: getCell(row.cells, "mic") || undefined,
        quantityRaw: getCell(row.cells, "quantity"),
        unitPriceRaw: getCell(row.cells, "unitPrice"),
        currencyRaw: getCell(row.cells, "currency"),
        fxRateToPlnRaw: getCell(row.cells, "fxRateToPln") || undefined,
        feeRaw: getCell(row.cells, "fee") || "0",
        splitRatioRaw: getCell(row.cells, "splitRatio") || undefined,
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
