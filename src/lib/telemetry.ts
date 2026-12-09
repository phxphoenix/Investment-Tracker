import { metrics, SpanStatusCode, trace, type Attributes } from "@opentelemetry/api";

const tracer = trace.getTracer("vestra-ledger", "0.1.0");
const meter = metrics.getMeter("vestra-ledger", "0.1.0");

export const appMetrics = {
  httpRequestDurationMs: meter.createHistogram("http_request_duration_ms", {
    description: "HTTP handler duration in milliseconds",
    unit: "ms",
  }),
  marketSyncTickersSucceeded: meter.createCounter("market_sync_tickers_succeeded", {
    description: "Number of market tickers successfully synced",
  }),
  marketSyncTickersFailed: meter.createCounter("market_sync_tickers_failed", {
    description: "Number of market tickers that failed during sync",
  }),
  marketStaleInstrumentsCount: meter.createUpDownCounter("market_stale_instruments_count", {
    description: "Number of currently stale instruments in central market cache",
  }),
  adminAccessDeniedTotal: meter.createCounter("admin_access_denied_total", {
    description: "Total denied admin portfolio access attempts without consent",
  }),
};

export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  fn: () => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const result = await fn();
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : "Unknown error",
      });
      throw error;
    } finally {
      span.end();
    }
  });
}

export function withSyncSpan<T>(
  name: string,
  attributes: Attributes,
  fn: () => T,
): T {
  return tracer.startActiveSpan(name, { attributes }, (span) => {
    try {
      const result = fn();
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : "Unknown error",
      });
      throw error;
    } finally {
      span.end();
    }
  });
}

export async function withHttpTelemetry(
  route: string,
  method: string,
  fn: () => Promise<Response>,
): Promise<Response> {
  const startedAt = performance.now();
  let statusCode = 500;
  return withSpan(
    "http.request",
    {
      "http.route": route,
      "http.request.method": method,
    },
    async () => {
      try {
        const response = await fn();
        statusCode = response.status;
        return response;
      } finally {
        const durationMs = Math.max(0, performance.now() - startedAt);
        appMetrics.httpRequestDurationMs.record(durationMs, {
          "http.route": route,
          "http.request.method": method,
          "http.response.status_code": statusCode,
        });
      }
    },
  );
}
