import { and, desc, eq, lte } from "drizzle-orm";
import type { FxRateAdapter } from "@/contracts/market-data";
import type { FxResolveResponseDto } from "@/contracts/transactions";
import type { DbExecutor } from "@/db";
import { fxRates } from "@/db/schema";
import { formatFixed8 } from "@/lib/decimal";
import { notFoundError, validationError } from "@/lib/errors";
import { NbpFxAdapter } from "./nbp-adapter";

export interface StoredFxRateCandidate {
  rateDate: string;
  rate: string;
}

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().slice(0, 10);
}

/**
 * Pure NBP Table A carry-forward FX resolver (AC-22).
 * Selects the rate matching requestedDate or the latest prior business-day rate.
 */
export function resolveFxFromRates(
  currencyInput: string,
  requestedDate: string,
  availableRates: readonly StoredFxRateCandidate[],
): FxResolveResponseDto {
  const currency = currencyInput.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw validationError("Currency must be a 3-letter ISO code");
  }
  if (!ISO_DATE_REGEX.test(requestedDate)) {
    throw validationError("Date must be formatted as YYYY-MM-DD");
  }

  if (currency === "PLN") {
    return {
      currency: "PLN",
      requestedDate,
      resolvedRateDate: requestedDate,
      rateToPln: "1.00000000",
      source: "IDENTITY_PLN",
      isCarryForward: false,
    };
  }

  let best: StoredFxRateCandidate | null = null;
  for (const candidate of availableRates) {
    if (candidate.rateDate <= requestedDate) {
      if (!best || candidate.rateDate > best.rateDate) {
        best = candidate;
      }
    }
  }

  if (!best) {
    throw notFoundError(
      `No NBP Table A exchange rate found for ${currency}/PLN on or before ${requestedDate}.`,
    );
  }

  const isCarryForward = best.rateDate < requestedDate;
  return {
    currency,
    requestedDate,
    resolvedRateDate: best.rateDate,
    rateToPln: formatFixed8(best.rate),
    source: isCarryForward ? "NBP_CARRY_FORWARD" : "NBP_TABLE_A",
    isCarryForward,
  };
}

export interface ResolveFxRateForDateOptions {
  fxAdapter?: FxRateAdapter;
  fetchIfMissing?: boolean;
  lookbackDays?: number;
}

/**
 * Resolves the transaction-date FX rate to PLN from the central fx_rates cache,
 * optionally backfilling missing historical NBP Table A rates on demand.
 */
export async function resolveFxRateForDate(
  db: DbExecutor,
  currencyInput: string,
  requestedDate: string,
  options?: ResolveFxRateForDateOptions,
): Promise<FxResolveResponseDto> {
  const currency = currencyInput.trim().toUpperCase();
  if (currency === "PLN") {
    return resolveFxFromRates("PLN", requestedDate, []);
  }

  const pair = `${currency}/PLN`;
  const [cached] = await db
    .select({
      rateDate: fxRates.rateDate,
      rate: fxRates.rate,
    })
    .from(fxRates)
    .where(
      and(eq(fxRates.currencyPair, pair), lte(fxRates.rateDate, requestedDate)),
    )
    .orderBy(desc(fxRates.rateDate))
    .limit(1);

  if (cached && cached.rateDate === requestedDate) {
    return resolveFxFromRates(currency, requestedDate, [cached]);
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const shouldFetch =
    (options?.fetchIfMissing ?? true) && requestedDate <= todayIso;

  // If exact date isn't cached yet, try fetching a short window from NBP Table A
  if (shouldFetch && (!cached || cached.rateDate < shiftIsoDate(requestedDate, -3))) {
    const adapter = options?.fxAdapter ?? new NbpFxAdapter();
    const lookback = options?.lookbackDays ?? 14;
    const startDate = shiftIsoDate(requestedDate, -lookback);
    try {
      const fetched = await adapter.fetchRatesForDateRange(
        currency,
        startDate,
        requestedDate,
      );
      if (fetched.length > 0) {
        await db
          .insert(fxRates)
          .values(
            fetched.map((r) => ({
              currencyPair: pair,
              rateDate: r.rateDate,
              rate: r.rate,
              source: r.source,
            })),
          )
          .onConflictDoNothing({
            target: [fxRates.currencyPair, fxRates.rateDate],
          });
        return resolveFxFromRates(
          currency,
          requestedDate,
          cached ? [cached, ...fetched] : fetched,
        );
      }
    } catch {
      // Fall back to existing cached carry-forward rate if NBP is unreachable
    }
  }

  return resolveFxFromRates(currency, requestedDate, cached ? [cached] : []);
}
