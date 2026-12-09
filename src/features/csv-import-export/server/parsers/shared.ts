import { parse as parseCsvSync } from "csv-parse/sync";
import ExcelJS from "exceljs";
import type { ImportRowError, ParsedLedgerCandidate } from "@/contracts/import-export";
import type { FxResolutionSource, TransactionType } from "@/contracts/transactions";
import { ZERO, d, formatFixed8 } from "@/lib/decimal";
import { computeCanonicalDedupHash } from "../dedup";
import { assertSafeZipArchiveSize } from "../upload-guard";

export interface RawTableRow {
  lineNumber: number;
  cells: string[];
}

const VALID_ISO_CURRENCIES: Set<string> = (() => {
  try {
    const list = Intl.supportedValuesOf("currency");
    const set = new Set(list.map((c) => c.toUpperCase()));
    set.delete("XXX");
    set.delete("XTS");
    return set;
  } catch {
    return new Set(["PLN", "USD", "EUR", "GBP", "CHF", "JPY", "CZK", "CAD", "AUD", "SEK", "NOK", "DKK"]);
  }
})();

const VALID_TX_TYPES = new Set<TransactionType>([
  "BUY",
  "SELL",
  "DIVIDEND",
  "WHT",
  "FEE",
  "SPLIT",
]);

const VALID_FX_SOURCES = new Set<FxResolutionSource>([
  "NBP_TABLE_A",
  "NBP_CARRY_FORWARD",
  "MANUAL",
  "IDENTITY_PLN",
]);

export function normalizeHeaderName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ł/g, "l")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function detectCsvDelimiter(csvText: string): "," | ";" | "\t" {
  const lines = csvText.split(/\r?\n/).slice(0, 10);
  let semiScore = 0;
  let commaScore = 0;
  let tabScore = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    semiScore += (line.match(/;/g) ?? []).length;
    commaScore += (line.match(/,/g) ?? []).length;
    tabScore += (line.match(/\t/g) ?? []).length;
  }
  if (tabScore > semiScore && tabScore > commaScore) return "\t";
  if (semiScore > commaScore) return ";";
  return ",";
}

export function readCsvRows(
  fileBuffer: Buffer,
  delimiterOverride?: "," | ";" | "\t",
): RawTableRow[] {
  const csvText = decodeTextBuffer(fileBuffer);
  const delimiter = delimiterOverride ?? detectCsvDelimiter(csvText);

  const parsed = parseCsvSync(csvText, {
    bom: true,
    delimiter,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
    trim: false,
    info: true,
  }) as Array<{ record: string[]; info: { lines: number } }>;

  return parsed.map((entry) => ({
    lineNumber: entry.info.lines,
    cells: entry.record.map((c) => (typeof c === "string" ? c : "")),
  }));
}

export function decodeTextBuffer(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le");
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  return buffer.toString("utf8");
}

function extractExcelCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "object") {
    if ("result" in value && value.result !== undefined) {
      return extractExcelCellText(value.result as ExcelJS.CellValue);
    }
    if ("text" in value && typeof value.text === "string") {
      return value.text.trim();
    }
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join("").trim();
    }
    if ("hyperlink" in value && typeof value.hyperlink === "string") {
      return ("text" in value && typeof value.text === "string" ? value.text : value.hyperlink).trim();
    }
  }
  return "";
}

export interface WorkbookSheetData {
  sheetName: string;
  rows: RawTableRow[];
}

export async function readXlsxSheets(fileBuffer: Buffer): Promise<WorkbookSheetData[]> {
  assertSafeZipArchiveSize(fileBuffer);
  const workbook = new ExcelJS.Workbook();
  // Cast to satisfy exceljs Buffer typing on Node 22 @types/node
  await workbook.xlsx.load(fileBuffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

  const sheets: WorkbookSheetData[] = [];
  for (const worksheet of workbook.worksheets) {
    const rows: RawTableRow[] = [];
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const values = Array.isArray(row.values) ? row.values.slice(1) : [];
      const cells = values.map((v) => extractExcelCellText(v));
      if (cells.some((c) => c.length > 0)) {
        rows.push({ lineNumber: rowNumber, cells });
      }
    });
    if (rows.length > 0) {
      sheets.push({ sheetName: worksheet.name, rows });
    }
  }
  return sheets;
}

/**
 * Parses localized decimals (Polish "1 234,56" or standard "1234.56") strictly via decimal.js.
 */
export function parseLocalizedDecimal(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/\u00a0/g, "")
    .replace(/\s+/g, "");
  if (!cleaned) {
    return null;
  }

  let normalized = cleaned;
  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");

  if (hasComma && hasDot) {
    // Determine whether comma or dot is the decimal separator by last position
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      // European: 1.234,56
      normalized = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      // US: 1,234.56
      normalized = cleaned.replace(/,/g, "");
    }
  } else if (hasComma) {
    const commaCount = (cleaned.match(/,/g) ?? []).length;
    if (commaCount > 1) {
      return null;
    }
    normalized = cleaned.replace(",", ".");
  }

  if (!/^-?\d+(\.\d{1,12})?$/.test(normalized)) {
    return null;
  }

  try {
    const parsed = d(normalized);
    return parsed.toFixed(8);
  } catch {
    return null;
  }
}

export function parseNonNegativeLocalizedDecimal(raw: string): string | null {
  const parsed = parseLocalizedDecimal(raw);
  if (!parsed) {
    return null;
  }
  try {
    return d(parsed).gte(ZERO) ? parsed : null;
  } catch {
    return null;
  }
}

export function parsePositiveLocalizedDecimal(raw: string): string | null {
  const parsed = parseLocalizedDecimal(raw);
  if (!parsed) {
    return null;
  }
  try {
    return d(parsed).gt(ZERO) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parses ISO-8601, "YYYY-MM-DD HH:MM(:SS)", or European "DD.MM.YYYY( HH:MM(:SS))".
 * Returns canonical UTC ISO-8601 string or null if invalid.
 */
export function parseFlexibleTimestamp(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  // ISO-8601 with explicit offset or Z
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const date = new Date(trimmed);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  // YYYY-MM-DD HH:MM(:SS) or YYYY-MM-DD
  const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(
    trimmed,
  );
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    const hour = Number(ymdMatch[4] ?? "0");
    const min = Number(ymdMatch[5] ?? "0");
    const sec = Number(ymdMatch[6] ?? "0");
    return buildUtcIso(year, month, day, hour, min, sec);
  }

  // DD.MM.YYYY( HH:MM(:SS)) or DD-MM-YYYY( HH:MM(:SS))
  const dmyMatch = /^(\d{2})[.-](\d{2})[.-](\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(
    trimmed,
  );
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    const hour = Number(dmyMatch[4] ?? "0");
    const min = Number(dmyMatch[5] ?? "0");
    const sec = Number(dmyMatch[6] ?? "0");
    return buildUtcIso(year, month, day, hour, min, sec);
  }

  return null;
}

function buildUtcIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  min: number,
  sec: number,
): string | null {
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    min < 0 ||
    min > 59 ||
    sec < 0 ||
    sec > 59
  ) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, min, sec, 0));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.toISOString();
}

export function validateIsoCurrency(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    return null;
  }
  return VALID_ISO_CURRENCIES.has(code) ? code : null;
}

export function normalizeTransactionType(raw: string): TransactionType | null {
  const upper = raw.trim().toUpperCase();
  return VALID_TX_TYPES.has(upper as TransactionType)
    ? (upper as TransactionType)
    : null;
}

export function normalizeFxSource(raw: string | undefined): FxResolutionSource | undefined {
  if (!raw || !raw.trim()) {
    return undefined;
  }
  const upper = raw.trim().toUpperCase();
  return VALID_FX_SOURCES.has(upper as FxResolutionSource)
    ? (upper as FxResolutionSource)
    : undefined;
}

export interface CandidateValidationInput {
  lineNumber: number;
  accountName: string;
  executedAtRaw: string;
  typeRaw: string;
  isin?: string;
  ticker: string;
  mic?: string;
  quantityRaw: string;
  unitPriceRaw: string;
  currencyRaw: string;
  fxRateToPlnRaw?: string;
  fxSourceRaw?: string;
  feeRaw?: string;
  splitRatioRaw?: string;
  notes?: string;
}

export function buildValidatedCandidate(
  input: CandidateValidationInput,
): { candidate?: ParsedLedgerCandidate; error?: ImportRowError } {
  const lineNumber = input.lineNumber;
  const accountName = input.accountName.trim();
  if (!accountName || accountName.length > 80) {
    return {
      error: {
        lineNumber,
        field: "accountName",
        message: `Account name must be 1..80 characters on line ${lineNumber}`,
      },
    };
  }

  const executedAt = parseFlexibleTimestamp(input.executedAtRaw);
  if (!executedAt) {
    return {
      error: {
        lineNumber,
        field: "executedAt",
        message: `Invalid transaction date/time "${input.executedAtRaw}" on line ${lineNumber}`,
      },
    };
  }

  const type = normalizeTransactionType(input.typeRaw);
  if (!type) {
    return {
      error: {
        lineNumber,
        field: "type",
        message: `Unsupported transaction type "${input.typeRaw}" on line ${lineNumber}`,
      },
    };
  }

  const ticker = input.ticker.trim();
  const isin = input.isin?.trim() || undefined;
  if (!ticker && !isin) {
    return {
      error: {
        lineNumber,
        field: "ticker",
        message: `Missing ticker or ISIN on line ${lineNumber}`,
      },
    };
  }

  const quantity = parseNonNegativeLocalizedDecimal(input.quantityRaw);
  if (!quantity) {
    return {
      error: {
        lineNumber,
        field: "quantity",
        message: `Invalid decimal quantity on line ${lineNumber}`,
      },
    };
  }
  if ((type === "BUY" || type === "SELL") && d(quantity).lte(ZERO)) {
    return {
      error: {
        lineNumber,
        field: "quantity",
        message: `${type} quantity must be greater than 0 on line ${lineNumber}`,
      },
    };
  }

  const unitPrice = parseNonNegativeLocalizedDecimal(input.unitPriceRaw);
  if (!unitPrice) {
    return {
      error: {
        lineNumber,
        field: "unitPrice",
        message: `Invalid decimal unit price on line ${lineNumber}`,
      },
    };
  }

  const currency = validateIsoCurrency(input.currencyRaw);
  if (!currency) {
    return {
      error: {
        lineNumber,
        field: "currency",
        message: `Unknown 3-letter ISO currency "${input.currencyRaw}" on line ${lineNumber}`,
      },
    };
  }

  const feeStr = input.feeRaw?.trim() ? input.feeRaw : "0";
  const fee = parseNonNegativeLocalizedDecimal(feeStr);
  if (!fee) {
    return {
      error: {
        lineNumber,
        field: "fee",
        message: `Invalid decimal fee on line ${lineNumber}`,
      },
    };
  }

  let fxRateToPln: string | undefined;
  if (input.fxRateToPlnRaw && input.fxRateToPlnRaw.trim() !== "") {
    const parsedFx = parsePositiveLocalizedDecimal(input.fxRateToPlnRaw);
    if (!parsedFx) {
      return {
        error: {
          lineNumber,
          field: "fxRateToPln",
          message: `Invalid positive FX rate on line ${lineNumber}`,
        },
      };
    }
    fxRateToPln = parsedFx;
  }

  let splitRatio: string | undefined;
  if (type === "SPLIT") {
    if (!input.splitRatioRaw || !input.splitRatioRaw.trim()) {
      return {
        error: {
          lineNumber,
          field: "splitRatio",
          message: `SPLIT requires a positive splitRatio on line ${lineNumber}`,
        },
      };
    }
    const parsedSplit = parsePositiveLocalizedDecimal(input.splitRatioRaw);
    if (!parsedSplit) {
      return {
        error: {
          lineNumber,
          field: "splitRatio",
          message: `Invalid positive splitRatio on line ${lineNumber}`,
        },
      };
    }
    splitRatio = parsedSplit;
  }

  const fxSource = normalizeFxSource(input.fxSourceRaw);
  const mic = input.mic?.trim() || undefined;
  const notes =
    input.notes && input.notes.length > 0 ? input.notes.slice(0, 500) : undefined;
  const resolvedTicker = ticker || isin!;

  const dedupHash = computeCanonicalDedupHash({
    executedAt,
    accountName,
    type,
    ticker: resolvedTicker,
    quantity: formatFixed8(quantity),
    unitPrice: formatFixed8(unitPrice),
    currency,
    fee: formatFixed8(fee),
    splitRatio,
  });

  return {
    candidate: {
      lineNumber,
      accountName,
      executedAt,
      type,
      isin,
      ticker: resolvedTicker,
      mic,
      quantity,
      unitPrice,
      currency,
      fxRateToPln,
      fxSource,
      fee,
      splitRatio,
      notes,
      dedupHash,
    },
  };
}
