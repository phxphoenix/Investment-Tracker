const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r]/;
const ESCAPED_FORMULA_PATTERN = /^'([=+\-@\t\r])/;

/**
 * Neutralize spreadsheet formula injection vectors per OWASP CSV Injection guidance (AC-16).
 * Prefixes values starting with =, +, -, @, \t, or \r with a single apostrophe (').
 */
export function neutralizeCsvCell(raw: string): string {
  if (FORMULA_TRIGGER_PATTERN.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

/**
 * Losslessly reverse `neutralizeCsvCell` on Universal CSV re-import (AC-12, AC-16).
 * Only strips a single leading apostrophe when immediately followed by [=+\-@\t\r].
 */
export function unescapeCsvCell(cell: string): string {
  if (ESCAPED_FORMULA_PATTERN.test(cell)) {
    return cell.slice(1);
  }
  return cell;
}

/**
 * Neutralize formula prefixes and apply RFC 4180 CSV field quoting when needed.
 */
export function escapeCsvField(raw: string): string {
  const safe = neutralizeCsvCell(raw);
  if (
    safe.includes(",") ||
    safe.includes('"') ||
    safe.includes("\n") ||
    safe.includes("\r") ||
    safe.includes("\t")
  ) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function stringifyCsvRow(fields: readonly string[]): string {
  return fields.map((field) => escapeCsvField(field)).join(",");
}
