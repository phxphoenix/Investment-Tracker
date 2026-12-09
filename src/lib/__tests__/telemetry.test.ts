import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as portfolioSummaryGet } from "@/app/api/portfolio/summary/route";
import { POST as importCommitPost } from "@/app/api/import/commit/route";
import { POST as internalSyncPost } from "@/app/api/internal/sync/route";
import { GET as transactionsGet } from "@/app/api/transactions/route";
import type { AppDatabase } from "@/db";
import { withTenantTransactionOn } from "@/db/rls";
import { replayLedgerPositions } from "@/features/ledger-engine/wac-replay";
import * as telemetry from "@/lib/telemetry";
import { runMarketSync } from "@/worker/sync-runner";

describe("OpenTelemetry spans and metrics instrumentation (DEF-3)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("emits db.with_tenant_transaction and ledger.wac_replay spans", async () => {
    const withSpanSpy = vi.spyOn(telemetry, "withSpan");
    const withSyncSpanSpy = vi.spyOn(telemetry, "withSyncSpan");

    const mockTx = {
      execute: vi.fn(async () => ({ rows: [] })),
    };
    const mockDb = {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
    } as unknown as AppDatabase;

    await withTenantTransactionOn(mockDb, randomUUID(), async () => "ok");
    expect(withSpanSpy).toHaveBeenCalledWith(
      "db.with_tenant_transaction",
      { "db.system": "postgresql" },
      expect.any(Function),
    );

    replayLedgerPositions([
      {
        id: "tx-1",
        accountId: "acc-1",
        instrumentId: "inst-1",
        type: "BUY",
        executedAt: "2026-06-01T10:00:00.000Z",
        quantity: "1",
        unitPrice: "100",
        currency: "PLN",
        fxRateToPln: "1",
        fee: "0",
      },
    ]);
    expect(withSyncSpanSpy).toHaveBeenCalledWith(
      "ledger.wac_replay",
      { transactionCount: 1 },
      expect.any(Function),
    );
  });

  it("emits worker.nbp_fx_sync span and marketStaleInstrumentsCount metric during sync", async () => {
    const withSpanSpy = vi.spyOn(telemetry, "withSpan");
    const staleMetricSpy = vi.spyOn(telemetry.appMetrics.marketStaleInstrumentsCount, "add");

    await runMarketSync({
      force: true,
      store: {
        async getActiveSyncTargets() {
          return [];
        },
        async upsertMarketPrice() {},
        async markMarketPriceError() {},
        async upsertFxRates() {
          return 0;
        },
        async insertSyncLog() {},
      },
      adapters: [],
      fxAdapter: {
        async fetchRatesForDateRange() {
          return [];
        },
      },
    });

    expect(withSpanSpy).toHaveBeenCalledWith(
      "worker.nbp_fx_sync",
      expect.objectContaining({ currenciesCount: expect.any(Number) }),
      expect.any(Function),
    );
    expect(staleMetricSpy).toHaveBeenCalledWith(0, { targetsCount: 0 });
  });

  it("records http.request span and httpRequestDurationMs across instrumented API routes", async () => {
    const httpTelemetrySpy = vi.spyOn(telemetry, "withHttpTelemetry");
    const durationSpy = vi.spyOn(telemetry.appMetrics.httpRequestDurationMs, "record");

    await portfolioSummaryGet(new Request("http://localhost/api/portfolio/summary"));
    await transactionsGet(new Request("http://localhost/api/transactions"));
    await importCommitPost(
      new Request("http://localhost/api/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    );
    await internalSyncPost(
      new Request("http://localhost/api/internal/sync", { method: "POST" }),
    );

    expect(httpTelemetrySpy).toHaveBeenCalledWith(
      "/api/portfolio/summary",
      "GET",
      expect.any(Function),
    );
    expect(httpTelemetrySpy).toHaveBeenCalledWith(
      "/api/transactions",
      "GET",
      expect.any(Function),
    );
    expect(httpTelemetrySpy).toHaveBeenCalledWith(
      "/api/import/commit",
      "POST",
      expect.any(Function),
    );
    expect(httpTelemetrySpy).toHaveBeenCalledWith(
      "/api/internal/sync",
      "POST",
      expect.any(Function),
    );
    expect(durationSpy).toHaveBeenCalledTimes(4);
  });
});
