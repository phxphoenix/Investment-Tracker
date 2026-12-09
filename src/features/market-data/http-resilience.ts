import { ZERO, d, formatFixed8 } from "@/lib/decimal";

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
}

export class HttpStatusError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function combineAbortSignals(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (callerSignal.aborted) {
    controller.abort(callerSignal.reason);
    return controller.signal;
  }
  callerSignal.addEventListener("abort", abort, { once: true });
  timeoutSignal.addEventListener("abort", abort, { once: true });
  return controller.signal;
}

export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 10_000);
  }
  return undefined;
}

export function isTransientError(error: unknown): boolean {
  if (error instanceof HttpStatusError) {
    return error.status === 429 || error.status >= 500;
  }
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") {
      return status === 429 || status >= 500;
    }
  }
  if (error instanceof Error) {
    if (error.name === "AbortError") {
      return false;
    }
    if (error.name === "TimeoutError") {
      return true;
    }
    const msg = error.message.toLowerCase();
    if (
      msg.includes("timeout") ||
      msg.includes("econnreset") ||
      msg.includes("etimedout") ||
      msg.includes("eai_again") ||
      msg.includes("network") ||
      msg.includes("fetch failed") ||
      msg.includes("429") ||
      msg.includes("503") ||
      msg.includes("502")
    ) {
      return true;
    }
  }
  return false;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Executes an async operation with per-attempt AbortSignal.timeout and bounded
 * exponential backoff + jitter on transient (429 / 5xx / network) failures.
 */
export async function withRetryAndTimeout<T>(
  operation: (signal: AbortSignal, attempt: number) => Promise<T>,
  options?: RetryOptions & { signal?: AbortSignal },
): Promise<T> {
  const maxRetries = options?.maxRetries ?? 2;
  const baseDelayMs = options?.baseDelayMs ?? 250;
  const maxDelayMs = options?.maxDelayMs ?? 4_000;
  const timeoutMs = options?.timeoutMs ?? 8_000;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options?.signal?.aborted) {
      throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    const attemptSignal = combineAbortSignals(options?.signal, timeoutMs);
    try {
      return await operation(attemptSignal, attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= maxRetries || options?.signal?.aborted || !isTransientError(error)) {
        throw error;
      }

      const retryAfter =
        error instanceof HttpStatusError ? error.retryAfterMs : undefined;
      const expBackoff = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      const jitter = Math.floor(Math.random() * Math.max(1, expBackoff * 0.3));
      const delay = retryAfter !== undefined ? Math.min(maxDelayMs, retryAfter) : expBackoff + jitter;
      await sleep(delay, options?.signal);
    }
  }

  throw lastError;
}

/**
 * Processes items with bounded concurrency, preserving item order and isolating
 * individual item failures via PromiseSettledResult.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) {
    return [];
  }
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let cursor = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) {
        return;
      }
      const item = items[idx];
      if (item === undefined) {
        return;
      }
      try {
        const value = await worker(item, idx);
        results[idx] = { status: "fulfilled", value };
      } catch (reason) {
        results[idx] = { status: "rejected", reason };
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export function parsePositiveDecimalString(
  raw: string | number | null | undefined,
  label: string,
): string {
  if (raw === null || raw === undefined) {
    throw new Error(`Missing ${label}`);
  }
  const str = typeof raw === "number" ? raw.toString() : raw.trim();
  if (!str || str === "NaN" || str === "Infinity" || str === "-Infinity") {
    throw new Error(`Non-finite ${label}`);
  }
  const parsed = d(str);
  if (parsed.lte(ZERO)) {
    throw new Error(`Non-positive ${label}: ${str}`);
  }
  return formatFixed8(parsed);
}

export function deduplicateTargets<T extends { instrumentId: string }>(
  targets: readonly T[],
): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const target of targets) {
    if (!seen.has(target.instrumentId)) {
      seen.add(target.instrumentId);
      unique.push(target);
    }
  }
  return unique;
}
