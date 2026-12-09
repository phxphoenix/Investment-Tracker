import type { FxRateAdapter } from "@/contracts/market-data";
import {
  HttpStatusError,
  parsePositiveDecimalString,
  parseRetryAfterMs,
  withRetryAndTimeout,
  type RetryOptions,
} from "./http-resilience";

interface NbpApiResponse {
  table: string;
  currency: string;
  code: string;
  rates: Array<{
    no: string;
    effectiveDate: string;
    mid: number;
  }>;
}

export interface NbpFxAdapterOptions {
  fetchFn?: typeof fetch;
  retryOptions?: RetryOptions;
}

const MAX_NBP_RANGE_DAYS = 93;

function addDaysUtc(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function splitDateRangeIntoChunks(
  startDate: string,
  endDate: string,
): Array<{ start: string; end: string }> {
  if (startDate > endDate) {
    return [];
  }
  const chunks: Array<{ start: string; end: string }> = [];
  let cursor = startDate;
  while (cursor <= endDate) {
    const maxEnd = addDaysUtc(cursor, MAX_NBP_RANGE_DAYS - 1);
    const chunkEnd = maxEnd < endDate ? maxEnd : endDate;
    chunks.push({ start: cursor, end: chunkEnd });
    cursor = addDaysUtc(chunkEnd, 1);
  }
  return chunks;
}

export class NbpFxAdapter implements FxRateAdapter {
  private readonly fetchFn: typeof fetch;
  private readonly retryOptions?: RetryOptions;

  constructor(options?: NbpFxAdapterOptions) {
    this.fetchFn = options?.fetchFn ?? fetch;
    this.retryOptions = options?.retryOptions;
  }

  async fetchRatesForDateRange(
    currency: string,
    startDate: string,
    endDate: string,
    signal?: AbortSignal,
  ): Promise<Array<{ rateDate: string; rate: string; source: "NBP_TABLE_A" }>> {
    const code = currency.trim().toUpperCase();
    if (code === "PLN") {
      return [];
    }

    const chunks = splitDateRangeIntoChunks(startDate, endDate);
    const resultsByDate = new Map<string, string>();

    for (const chunk of chunks) {
      const rates = await withRetryAndTimeout(
        async (attemptSignal) => {
          const url = `https://api.nbp.pl/api/exchangerates/rates/a/${encodeURIComponent(code.toLowerCase())}/${chunk.start}/${chunk.end}/?format=json`;
          const res = await this.fetchFn(url, {
            method: "GET",
            headers: { Accept: "application/json" },
            signal: attemptSignal,
          });

          // NBP returns 404 when no Table A rates were published in that window (weekends/holidays)
          if (res.status === 404) {
            return [] as Array<{ effectiveDate: string; mid: number }>;
          }
          if (!res.ok) {
            throw new HttpStatusError(
              res.status,
              `NBP API HTTP ${res.status}`,
              parseRetryAfterMs(res.headers.get("Retry-After")),
            );
          }

          const body = (await res.json()) as NbpApiResponse;
          return Array.isArray(body.rates) ? body.rates : [];
        },
        {
          timeoutMs: 8_000,
          maxRetries: 2,
          ...this.retryOptions,
          signal,
        },
      );

      for (const entry of rates) {
        if (!entry.effectiveDate || entry.mid == null) {
          continue;
        }
        const formatted = parsePositiveDecimalString(
          entry.mid,
          `nbpRate(${code},${entry.effectiveDate})`,
        );
        resultsByDate.set(entry.effectiveDate, formatted);
      }
    }

    return [...resultsByDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([rateDate, rate]) => ({
        rateDate,
        rate,
        source: "NBP_TABLE_A" as const,
      }));
  }
}
