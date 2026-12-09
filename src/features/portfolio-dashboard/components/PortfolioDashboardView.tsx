"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HoldingValuationDto } from "@/contracts/portfolio";
import { AppShell, type ImpersonationBannerInfo } from "@/components/AppShell";
import { MonetaryValue } from "@/components/PrivacyProvider";
import { d, ZERO } from "@/lib/decimal";
import type { PortfolioSummaryResponseDto } from "../server/dashboard-service";
import {
  formatDecimalWithCommas,
  formatMoneyWithCurrency,
  formatPercent,
  formatUtcTimestampLabel,
  getToneClass,
  verifyDecompositionIdentity,
} from "../formatting";
import {
  AssetAllocationDonutCard,
  ExposureRegionBarCard,
} from "./AllocationCharts";

interface DashboardFilters {
  accountId?: string;
  assetClass?: string;
  mic?: string;
  exposureRegion?: string;
  currency?: string;
  tag?: string;
  search?: string;
}

function buildSummaryQueryString(filters: DashboardFilters): string {
  const params = new URLSearchParams();
  if (filters.accountId) params.set("accountId", filters.accountId);
  if (filters.assetClass) params.set("assetClass", filters.assetClass);
  if (filters.mic) params.set("mic", filters.mic);
  if (filters.exposureRegion) params.set("exposureRegion", filters.exposureRegion);
  if (filters.currency) params.set("currency", filters.currency);
  if (filters.tag) params.set("tag", filters.tag);
  if (filters.search?.trim()) params.set("search", filters.search.trim());
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function computePctOfCost(numeratorPln: string, costBasisPln: string): string {
  const cost = d(costBasisPln);
  if (cost.lte(ZERO)) {
    return "0.00";
  }
  return d(numeratorPln).div(cost).times("100").toFixed(2);
}

export function PortfolioDashboardView({
  initialData,
}: {
  initialData: PortfolioSummaryResponseDto;
}) {
  const router = useRouter();
  const [summary, setSummary] = useState<PortfolioSummaryResponseDto>(initialData);
  const [filters, setFilters] = useState<DashboardFilters>({});
  const [searchInput, setSearchInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedPosition, setSelectedPosition] =
    useState<HoldingValuationDto | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const modalTriggerRef = useRef<HTMLButtonElement | null>(null);
  const closeModalBtnRef = useRef<HTMLButtonElement | null>(null);

  // Preserve baseline filter chip options from initial unfiltered load + current response
  const availableDimensionOptions = useMemo(() => {
    const assetClasses = new Set<string>(
      initialData.allocations.byAssetClass.map((b) => b.key),
    );
    const regions = new Set<string>(
      initialData.allocations.byExposureRegion.map((b) => b.key),
    );
    const currencies = new Set<string>(
      initialData.allocations.byCurrency.map((b) => b.key),
    );
    const tags = new Set<string>(
      initialData.allocations.byTag
        .filter((b) => b.key !== "__untagged__")
        .map((b) => b.key),
    );

    if (filters.assetClass) assetClasses.add(filters.assetClass);
    if (filters.exposureRegion) regions.add(filters.exposureRegion);
    if (filters.currency) currencies.add(filters.currency);
    if (filters.tag) tags.add(filters.tag);

    return {
      assetClasses: [...assetClasses],
      regions: [...regions],
      currencies: [...currencies],
      tags: [...tags],
    };
  }, [initialData, filters]);

  const fetchFilteredSummary = useCallback(async (nextFilters: DashboardFilters) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const qs = buildSummaryQueryString(nextFilters);
      const response = await fetch(`/api/portfolio/summary${qs}`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => null)) as
        | (PortfolioSummaryResponseDto & { detail?: string; code?: string })
        | null;

      if (!response.ok || !payload || !Array.isArray(payload.holdings)) {
        setErrorMessage(
          payload?.detail ??
            "Unable to recompute portfolio analytics snapshot. Please retry.",
        );
        return;
      }

      setSummary(payload);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setErrorMessage(
        "Network error while refreshing portfolio analytics snapshot.",
      );
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, []);

  const filtersRef = useRef<DashboardFilters>(filters);

  const updateFilters = useCallback(
    (updater: (prev: DashboardFilters) => DashboardFilters) => {
      const next = updater(filtersRef.current);
      filtersRef.current = next;
      setFilters(next);
      void fetchFilteredSummary(next);
    },
    [fetchFilteredSummary],
  );

  const handleClearFilters = useCallback(() => {
    setSearchInput("");
    const empty: DashboardFilters = {};
    filtersRef.current = empty;
    setFilters(empty);
    void fetchFilteredSummary(empty);
  }, [fetchFilteredSummary]);

  const handleEndImpersonation = useCallback(async () => {
    try {
      await fetch("/api/admin/impersonation/stop", { method: "POST" });
    } finally {
      router.push("/admin");
      router.refresh();
    }
  }, [router]);

  const impersonationBanner: ImpersonationBannerInfo | null = useMemo(() => {
    if (!summary.impersonation) {
      return null;
    }
    return {
      targetEmail: summary.impersonation.targetEmail,
      consentId: summary.impersonation.consentId,
      expiresAtLabel: formatUtcTimestampLabel(summary.impersonation.expiresAt),
      onEndImpersonation: () => {
        void handleEndImpersonation();
      },
    };
  }, [summary.impersonation, handleEndImpersonation]);

  useEffect(() => {
    if (!selectedPosition) {
      return;
    }
    closeModalBtnRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSelectedPosition(null);
        modalTriggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [selectedPosition]);

  const hasActiveFilters = Boolean(
    filters.accountId ||
      filters.assetClass ||
      filters.mic ||
      filters.exposureRegion ||
      filters.currency ||
      filters.tag ||
      filters.search?.trim(),
  );

  const decompIdentity = verifyDecompositionIdentity(
    summary.unrealizedPriceReturnPln,
    summary.unrealizedFxImpactPln,
    summary.unrealizedTotalPln,
  );
  const priceReturnPct = computePctOfCost(
    summary.unrealizedPriceReturnPln,
    summary.totalCostBasisPln,
  );
  const fxImpactPct = computePctOfCost(
    summary.unrealizedFxImpactPln,
    summary.totalCostBasisPln,
  );

  const selectedAccountLabel = filters.accountId
    ? (summary.accounts.find((a) => a.id === filters.accountId)?.name ??
        "Selected Account")
    : "All Accounts";

  return (
    <AppShell
      title="Portfolio Overview & P&L Decomposition"
      eyebrow="Vestra Ledger · Multi-Currency Wealth Analytics (Base: PLN)"
      showPrivacyToggle={true}
      impersonation={impersonationBanner}
      headerActions={
        <Link href="/ledger" className="ui-btn ui-btn-primary">
          + Add Transaction
        </Link>
      }
    >
      {/* Error Banner */}
      {errorMessage ? (
        <section className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-4 text-[var(--ui-danger)]" role="alert">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-base font-bold">
                Market Data &amp; Analytics Sync Degradation
              </h2>
              <p className="mt-1 mb-0 text-sm">{errorMessage}</p>
            </div>
            <button
              type="button"
              className="ui-btn"
              onClick={() => void fetchFilteredSummary(filters)}
            >
              Retry Refresh
            </button>
          </div>
        </section>
      ) : null}

      {/* Stale Quote Fallback Banner (AC-24) */}
      {summary.staleTickersCount > 0 ? (
        <div
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[var(--ui-radius-md)] border border-[#d97706] bg-[var(--ui-warning-bg)] px-4 py-3 text-sm text-[#78350f]"
          role="status"
        >
          <span>
            <strong>Stale Quote Fallback Active (AC-24):</strong> Cached quotes
            used for{" "}
            {summary.staleTickers.map((t, idx) => (
              <span key={`${t.ticker}-${t.mic}`}>
                {idx > 0 ? ", " : ""}
                <code>{t.ticker}</code> ({formatUtcTimestampLabel(t.fetchedAt)})
              </span>
            ))}
            .
          </span>
          <span className="ui-tabular inline-block rounded-full bg-[#fef3c7] px-2.5 py-0.5 text-xs font-bold text-[var(--ui-warning)] border border-[#d97706]">
            {summary.staleTickersCount}{" "}
            {summary.staleTickersCount === 1 ? "Stale Ticker" : "Stale Tickers"}
          </span>
        </div>
      ) : null}

      {/* Multi-Account Switcher (AC-5) */}
      <div
        className="mb-5 flex flex-wrap items-center gap-2"
        role="group"
        aria-label="Logical account filter"
      >
        <button
          type="button"
          aria-pressed={!filters.accountId}
          onClick={() =>
            updateFilters((prev) => ({ ...prev, accountId: undefined }))
          }
          className={`min-h-11 cursor-pointer rounded-full border px-4 py-1.5 text-[0.9375rem] font-semibold ${
            !filters.accountId
              ? "border-[var(--ui-primary)] bg-[var(--ui-primary)] text-white"
              : "border-[var(--ui-border)] bg-[var(--ui-surface)] text-[var(--ui-text)]"
          }`}
        >
          All Accounts
        </button>
        {summary.accounts.map((acc) => {
          const isSelected = filters.accountId === acc.id;
          return (
            <button
              key={acc.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() =>
                updateFilters((prev) => ({
                  ...prev,
                  accountId: prev.accountId === acc.id ? undefined : acc.id,
                }))
              }
              className={`min-h-11 cursor-pointer rounded-full border px-4 py-1.5 text-[0.9375rem] font-semibold ${
                isSelected
                  ? "border-[var(--ui-primary)] bg-[var(--ui-primary)] text-white"
                  : "border-[var(--ui-border)] bg-[var(--ui-surface)] text-[var(--ui-text)]"
              }`}
            >
              {acc.name}
            </button>
          );
        })}
      </div>

      {/* Loading Indicator */}
      {isLoading ? (
        <section
          className="ui-card mb-5"
          aria-busy="true"
          aria-live="polite"
          aria-label="Loading portfolio analytics"
        >
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            Replaying fixed-point WAC ledger and loading cached NBP FX valuations...
          </p>
        </section>
      ) : null}

      {/* Primary KPI Grid (AC-17, AC-18, AC-19, AC-28) */}
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <article className="ui-card">
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            Total Portfolio Value (PLN)
          </p>
          <p className="my-1 text-2xl font-bold text-[var(--ui-text)]">
            <MonetaryValue
              value={formatMoneyWithCurrency(summary.totalValuePln, "PLN")}
              currency="PLN"
            />
          </p>
          <p className="m-0 text-xs text-[var(--ui-text-muted)]">
            Cost Basis:{" "}
            <MonetaryValue
              value={formatMoneyWithCurrency(summary.totalCostBasisPln, "PLN")}
              currency="PLN"
            />
          </p>
        </article>

        <article className="ui-card">
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            Unrealized P&amp;L (Open Lots)
          </p>
          <p className={`my-1 text-2xl font-bold ${getToneClass(summary.unrealizedTotalPln)}`}>
            <MonetaryValue
              value={formatMoneyWithCurrency(summary.unrealizedTotalPln, "PLN", true)}
              currency="PLN"
            />
          </p>
          <p
            className={`ui-tabular m-0 text-xs ${getToneClass(summary.unrealizedReturnPct)}`}
            data-percentage="true"
          >
            {formatPercent(summary.unrealizedReturnPct, true)} return
          </p>
        </article>

        <article className="ui-card">
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            Realized P&amp;L (Closed + Net Div)
          </p>
          <p className={`my-1 text-2xl font-bold ${getToneClass(summary.realizedTotalPln)}`}>
            <MonetaryValue
              value={formatMoneyWithCurrency(summary.realizedTotalPln, "PLN", true)}
              currency="PLN"
            />
          </p>
          <p className="m-0 text-xs text-[var(--ui-text-muted)]">
            Closed:{" "}
            <MonetaryValue
              value={formatMoneyWithCurrency(summary.realizedCapitalPnlPln, "PLN", true)}
              currency="PLN"
            />{" "}
            &middot; Net Div/Cashflow:{" "}
            <MonetaryValue
              value={formatMoneyWithCurrency(summary.realizedCashflowPln, "PLN", true)}
              currency="PLN"
            />
          </p>
        </article>

        <article className="ui-card">
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            NBP Table A Spot Rates
          </p>
          {summary.latestFxRates.length > 0 ? (
            <>
              <p className="ui-tabular my-1 text-2xl font-bold text-[var(--ui-text)]">
                {summary.latestFxRates[0]!.rate} {summary.latestFxRates[0]!.pair}
              </p>
              <p className="ui-tabular m-0 text-xs text-[var(--ui-text-muted)]">
                {summary.latestFxRates
                  .slice(1, 3)
                  .map((r) => `${r.pair}: ${r.rate}`)
                  .join(" · ") || `Date: ${summary.latestFxRates[0]!.rateDate}`}
              </p>
            </>
          ) : (
            <>
              <p className="ui-tabular my-1 text-2xl font-bold text-[var(--ui-text)]">
                1.0000 PLN
              </p>
              <p className="m-0 text-xs text-[var(--ui-text-muted)]">
                Base currency PLN
              </p>
            </>
          )}
        </article>
      </div>

      {/* Price Return vs FX Impact Decomposition Strip (AC-18) */}
      <article className="ui-card mb-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
            Unrealized P&amp;L Decomposition: Price Return + FX Impact (AC-18)
          </h2>
          <span className="ui-tabular inline-block rounded-full bg-[var(--ui-success-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--ui-success)]">
            Decimal Identity {decompIdentity.isValid ? "Verified" : "Drift"} ({decompIdentity.driftPln} PLN drift)
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] p-3.5">
            <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
              Asset Price Return (PLN)
            </p>
            <p className={`my-1 text-xl font-bold ${getToneClass(summary.unrealizedPriceReturnPln)}`}>
              <MonetaryValue
                value={formatMoneyWithCurrency(
                  summary.unrealizedPriceReturnPln,
                  "PLN",
                  true,
                )}
                currency="PLN"
              />
            </p>
            <p
              className={`ui-tabular m-0 text-xs ${getToneClass(priceReturnPct)}`}
              data-percentage="true"
            >
              {formatPercent(priceReturnPct, true)} asset performance
            </p>
          </div>

          <div className="rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] p-3.5">
            <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
              FX Impact (Currency Translation)
            </p>
            <p className={`my-1 text-xl font-bold ${getToneClass(summary.unrealizedFxImpactPln)}`}>
              <MonetaryValue
                value={formatMoneyWithCurrency(
                  summary.unrealizedFxImpactPln,
                  "PLN",
                  true,
                )}
                currency="PLN"
              />
            </p>
            <p
              className={`ui-tabular m-0 text-xs ${getToneClass(fxImpactPct)}`}
              data-percentage="true"
            >
              {formatPercent(fxImpactPct, true)} FX impact
            </p>
          </div>

          <div className="rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] p-3.5">
            <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
              Total Unrealized PLN P&amp;L
            </p>
            <p className={`my-1 text-xl font-bold ${getToneClass(summary.unrealizedTotalPln)}`}>
              <MonetaryValue
                value={formatMoneyWithCurrency(summary.unrealizedTotalPln, "PLN", true)}
                currency="PLN"
              />
            </p>
            <p
              className="ui-tabular m-0 text-xs text-[var(--ui-text-muted)]"
              data-percentage="true"
            >
              {formatPercent(priceReturnPct, true)} + ({formatPercent(fxImpactPct, true)}) ={" "}
              {formatPercent(summary.unrealizedReturnPct, true)}
            </p>
          </div>
        </div>
      </article>

      {/* Multi-Dimensional Filter Chips & Search (AC-20) */}
      <article className="ui-card mb-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
            Multi-Dimensional Filters (AC-20)
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                updateFilters((prev) => ({
                  ...prev,
                  search: searchInput.trim() || undefined,
                }));
              }}
            >
              <label htmlFor="dashboard-search-input" className="sr-only">
                Search holdings by ticker, ISIN, or tag
              </label>
              <input
                id="dashboard-search-input"
                type="search"
                value={searchInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchInput(val);
                  updateFilters((prev) => ({
                    ...prev,
                    search: val.trim() || undefined,
                  }));
                }}
                placeholder="Search ticker, ISIN, tag..."
                className="min-h-11 w-56 rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-1.5 text-base text-[var(--ui-text)]"
              />
            </form>
            <button
              type="button"
              className="ui-btn"
              onClick={handleClearFilters}
              disabled={!hasActiveFilters}
            >
              Clear Filters
            </button>
          </div>
        </div>

        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label="Filter by asset class, exposure region, currency, or custom tag"
        >
          <button
            type="button"
            aria-pressed={!hasActiveFilters}
            onClick={handleClearFilters}
            className={`min-h-11 cursor-pointer rounded-[var(--ui-radius-sm)] border px-3 py-1.5 text-sm font-semibold ${
              !hasActiveFilters
                ? "border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] text-[var(--ui-primary)]"
                : "border-[var(--ui-border)] bg-[var(--ui-surface-muted)] text-[var(--ui-text)]"
            }`}
          >
            All Dimensions
          </button>

          {availableDimensionOptions.assetClasses.map((ac) => {
            const active = filters.assetClass === ac;
            return (
              <button
                key={`asset-${ac}`}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  updateFilters((prev) => ({
                    ...prev,
                    assetClass: prev.assetClass === ac ? undefined : ac,
                  }))
                }
                className={`min-h-11 cursor-pointer rounded-[var(--ui-radius-sm)] border px-3 py-1.5 text-sm font-semibold ${
                  active
                    ? "border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] text-[var(--ui-primary)]"
                    : "border-[var(--ui-border)] bg-[var(--ui-surface-muted)] text-[var(--ui-text)]"
                }`}
              >
                Asset: {ac}
              </button>
            );
          })}

          {availableDimensionOptions.regions.map((reg) => {
            const active = filters.exposureRegion === reg;
            return (
              <button
                key={`region-${reg}`}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  updateFilters((prev) => ({
                    ...prev,
                    exposureRegion: prev.exposureRegion === reg ? undefined : reg,
                  }))
                }
                className={`min-h-11 cursor-pointer rounded-[var(--ui-radius-sm)] border px-3 py-1.5 text-sm font-semibold ${
                  active
                    ? "border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] text-[var(--ui-primary)]"
                    : "border-[var(--ui-border)] bg-[var(--ui-surface-muted)] text-[var(--ui-text)]"
                }`}
              >
                Exposure: {reg}
              </button>
            );
          })}

          {availableDimensionOptions.tags.map((tag) => {
            const active = filters.tag === tag;
            return (
              <button
                key={`tag-${tag}`}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  updateFilters((prev) => ({
                    ...prev,
                    tag: prev.tag === tag ? undefined : tag,
                  }))
                }
                className={`min-h-11 cursor-pointer rounded-[var(--ui-radius-sm)] border px-3 py-1.5 text-sm font-semibold ${
                  active
                    ? "border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] text-[var(--ui-primary)]"
                    : "border-[var(--ui-border)] bg-[var(--ui-surface-muted)] text-[var(--ui-text)]"
                }`}
              >
                Tag: #{tag}
              </button>
            );
          })}

          {availableDimensionOptions.currencies.map((cur) => {
            const active = filters.currency === cur;
            return (
              <button
                key={`currency-${cur}`}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  updateFilters((prev) => ({
                    ...prev,
                    currency: prev.currency === cur ? undefined : cur,
                  }))
                }
                className={`min-h-11 cursor-pointer rounded-[var(--ui-radius-sm)] border px-3 py-1.5 text-sm font-semibold ${
                  active
                    ? "border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] text-[var(--ui-primary)]"
                    : "border-[var(--ui-border)] bg-[var(--ui-surface-muted)] text-[var(--ui-text)]"
                }`}
              >
                Currency: {cur}
              </button>
            );
          })}
        </div>
      </article>

      {/* Empty State vs Charts & Holdings Table */}
      {summary.holdings.length === 0 ? (
        <section
          className="ui-card py-12 text-center"
          aria-labelledby="empty-heading"
        >
          <h2 id="empty-heading" className="mt-0 mb-2 text-xl font-bold text-[var(--ui-text)]">
            {hasActiveFilters
              ? "No Positions Match Active Filters"
              : "No Open Positions or Ledger Entries Yet"}
          </h2>
          <p className="mx-auto mt-0 mb-6 max-w-lg text-sm text-[var(--ui-text-muted)]">
            {hasActiveFilters
              ? "Adjust or clear your account, exposure region, asset class, or custom tag filters to view holdings."
              : "Create a logical account (such as XTB, mBank IKE, or Crypto) and record your first transaction or import a CSV statement to see dual-currency PLN analytics."}
          </p>
          {hasActiveFilters ? (
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              onClick={handleClearFilters}
            >
              Clear Active Filters
            </button>
          ) : (
            <div className="flex flex-wrap justify-center gap-3">
              <Link href="/ledger" className="ui-btn ui-btn-primary">
                Add First Transaction
              </Link>
              <Link href="/import-export" className="ui-btn">
                Import CSV / XTB / mBank
              </Link>
            </div>
          )}
        </section>
      ) : (
        <>
          <div className="mb-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
            <AssetAllocationDonutCard
              buckets={summary.allocations.byAssetClass}
              holdingsCount={summary.holdings.length}
              activeAssetClass={filters.assetClass}
              onToggleAssetClass={(assetClass) =>
                updateFilters((prev) => ({
                  ...prev,
                  assetClass:
                    prev.assetClass === assetClass ? undefined : assetClass,
                }))
              }
            />
            <ExposureRegionBarCard
              buckets={summary.allocations.byExposureRegion}
              activeExposureRegion={filters.exposureRegion}
              onToggleExposureRegion={(region) =>
                updateFilters((prev) => ({
                  ...prev,
                  exposureRegion:
                    prev.exposureRegion === region ? undefined : region,
                }))
              }
            />
          </div>

          <article className="ui-card">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
                Open Positions (Dual-Currency &amp; Price/FX Split)
              </h2>
              <span className="text-xs font-medium text-[var(--ui-text-muted)]">
                Showing {summary.holdings.length}{" "}
                {summary.holdings.length === 1 ? "position" : "positions"} for{" "}
                {selectedAccountLabel}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[var(--ui-border)] bg-[var(--ui-surface-muted)] text-xs font-semibold text-[var(--ui-text-muted)]">
                    <th scope="col" className="p-3 whitespace-nowrap">
                      Instrument
                    </th>
                    <th scope="col" className="p-3 whitespace-nowrap">
                      Account &amp; Tags
                    </th>
                    <th scope="col" className="p-3 text-right whitespace-nowrap">
                      Qty
                    </th>
                    <th scope="col" className="p-3 text-right whitespace-nowrap">
                      Native Value
                    </th>
                    <th scope="col" className="p-3 text-right whitespace-nowrap">
                      PLN Value
                    </th>
                    <th scope="col" className="p-3 text-right whitespace-nowrap">
                      Price Return
                    </th>
                    <th scope="col" className="p-3 text-right whitespace-nowrap">
                      FX Impact
                    </th>
                    <th scope="col" className="p-3 text-right whitespace-nowrap">
                      Weight
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {summary.holdings.map((h) => {
                    const pricePct = computePctOfCost(
                      h.unrealizedPriceReturnPln ?? "0",
                      h.costBasisPln,
                    );
                    const fxPct = computePctOfCost(
                      h.unrealizedFxImpactPln ?? "0",
                      h.costBasisPln,
                    );

                    return (
                      <tr
                        key={`${h.accountId}-${h.instrumentId}`}
                        className="border-b border-[var(--ui-border)] align-top text-sm"
                      >
                        <td className="p-3">
                          <button
                            type="button"
                            className="ui-btn"
                            aria-haspopup="dialog"
                            onClick={(e) => {
                              modalTriggerRef.current = e.currentTarget;
                              setSelectedPosition(h);
                            }}
                          >
                            {h.ticker}
                          </button>
                          <span className="mt-1 block text-xs text-[var(--ui-text-muted)]">
                            {h.instrumentName} &middot; {h.mic} &middot;{" "}
                            {h.effectiveExposureRegion}
                          </span>
                        </td>

                        <td className="p-3">
                          <span className="font-medium text-[var(--ui-text)]">
                            {h.accountName}
                          </span>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {h.tags.map((tag) => (
                              <span
                                key={tag}
                                className="inline-block rounded-full border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] px-2 py-0.5 text-xs font-semibold text-[var(--ui-text-muted)]"
                              >
                                #{tag}
                              </span>
                            ))}
                            {h.isStale ? (
                              <span className="inline-block rounded-full bg-[var(--ui-warning-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-warning)]">
                                Stale
                              </span>
                            ) : (
                              <span className="inline-block rounded-full bg-[var(--ui-success-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-success)]">
                                Fresh
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="ui-tabular p-3 text-right whitespace-nowrap">
                          {formatDecimalWithCommas(h.heldQuantity, 8)}
                        </td>

                        <td className="p-3 text-right whitespace-nowrap">
                          {h.marketValueNative !== null ? (
                            <MonetaryValue
                              value={formatMoneyWithCurrency(
                                h.marketValueNative,
                                h.currency,
                              )}
                              currency={h.currency}
                            />
                          ) : (
                            <span className="text-xs text-[var(--ui-text-muted)]">
                              Unavailable
                            </span>
                          )}
                        </td>

                        <td className="p-3 text-right whitespace-nowrap">
                          {h.marketValuePln !== null ? (
                            <MonetaryValue
                              value={formatMoneyWithCurrency(h.marketValuePln, "PLN")}
                              currency="PLN"
                            />
                          ) : (
                            <span className="text-xs text-[var(--ui-text-muted)]">
                              Unavailable
                            </span>
                          )}
                        </td>

                        <td
                          className={`p-3 text-right whitespace-nowrap ${getToneClass(h.unrealizedPriceReturnPln)}`}
                        >
                          {h.unrealizedPriceReturnPln !== null ? (
                            <>
                              <MonetaryValue
                                value={formatMoneyWithCurrency(
                                  h.unrealizedPriceReturnPln,
                                  "PLN",
                                  true,
                                )}
                                currency="PLN"
                              />
                              <span
                                className="ui-tabular block text-xs font-normal"
                                data-percentage="true"
                              >
                                {formatPercent(pricePct, true)}
                              </span>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>

                        <td
                          className={`p-3 text-right whitespace-nowrap ${getToneClass(h.unrealizedFxImpactPln)}`}
                        >
                          {h.unrealizedFxImpactPln !== null ? (
                            <>
                              <MonetaryValue
                                value={formatMoneyWithCurrency(
                                  h.unrealizedFxImpactPln,
                                  "PLN",
                                  true,
                                )}
                                currency="PLN"
                              />
                              <span
                                className="ui-tabular block text-xs font-normal"
                                data-percentage="true"
                              >
                                {formatPercent(fxPct, true)}
                              </span>
                            </>
                          ) : (
                            "—"
                          )}
                        </td>

                        <td
                          className="ui-tabular p-3 text-right font-semibold whitespace-nowrap"
                          data-percentage="true"
                        >
                          {h.weightPct}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </article>
        </>
      )}

      {/* Position WAC & FX Decomposition Modal (AC-17, AC-18) */}
      {selectedPosition ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="position-modal-title"
          aria-describedby="position-modal-desc"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setSelectedPosition(null);
              modalTriggerRef.current?.focus();
            }
          }}
        >
          <div className="w-full max-w-lg rounded-[var(--ui-radius-lg)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-6 shadow-[var(--ui-shadow-lg)]">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <h2
                  id="position-modal-title"
                  className="m-0 text-lg font-bold text-[var(--ui-text)]"
                >
                  Position Breakdown: {selectedPosition.ticker} (
                  {selectedPosition.instrumentName})
                </h2>
                <p
                  id="position-modal-desc"
                  className="mt-1 mb-0 text-sm text-[var(--ui-text-muted)]"
                >
                  Weighted Average Cost (WAC) &amp; Price vs. FX Impact formula
                  verification (AC-18).
                </p>
              </div>
              <button
                ref={closeModalBtnRef}
                type="button"
                className="ui-btn"
                aria-label="Close position breakdown"
                onClick={() => {
                  setSelectedPosition(null);
                  modalTriggerRef.current?.focus();
                }}
              >
                Close
              </button>
            </div>

            <div className="divide-y divide-[var(--ui-border)] text-sm">
              <div className="flex justify-between py-2">
                <span>Open Quantity ({selectedPosition.accountName})</span>
                <strong className="ui-tabular">
                  {formatDecimalWithCommas(selectedPosition.heldQuantity, 8)}
                </strong>
              </div>
              <div className="flex justify-between py-2">
                <span>Weighted Avg Cost ({selectedPosition.currency})</span>
                <strong>
                  <MonetaryValue
                    value={formatMoneyWithCurrency(
                      selectedPosition.avgUnitCostNative,
                      selectedPosition.currency,
                    )}
                    currency={selectedPosition.currency}
                  />
                </strong>
              </div>
              <div className="flex justify-between py-2">
                <span>Cost Basis (PLN)</span>
                <strong>
                  <MonetaryValue
                    value={formatMoneyWithCurrency(
                      selectedPosition.costBasisPln,
                      "PLN",
                    )}
                    currency="PLN"
                  />
                </strong>
              </div>
              <div className="flex justify-between py-2">
                <span>
                  Current Spot FX ({selectedPosition.currency}/PLN)
                </span>
                <strong className="ui-tabular">
                  {selectedPosition.currentFxToPln
                    ? d(selectedPosition.currentFxToPln).toFixed(4)
                    : "Unavailable"}
                </strong>
              </div>
              <div className="flex justify-between py-2">
                <span>Price Return (PLN)</span>
                <strong className={getToneClass(selectedPosition.unrealizedPriceReturnPln)}>
                  {selectedPosition.unrealizedPriceReturnPln !== null ? (
                    <MonetaryValue
                      value={formatMoneyWithCurrency(
                        selectedPosition.unrealizedPriceReturnPln,
                        "PLN",
                        true,
                      )}
                      currency="PLN"
                    />
                  ) : (
                    "Unavailable"
                  )}
                </strong>
              </div>
              <div className="flex justify-between py-2">
                <span>FX Impact (PLN)</span>
                <strong className={getToneClass(selectedPosition.unrealizedFxImpactPln)}>
                  {selectedPosition.unrealizedFxImpactPln !== null ? (
                    <MonetaryValue
                      value={formatMoneyWithCurrency(
                        selectedPosition.unrealizedFxImpactPln,
                        "PLN",
                        true,
                      )}
                      currency="PLN"
                    />
                  ) : (
                    "Unavailable"
                  )}
                </strong>
              </div>
              <div className="flex justify-between py-2">
                <span>Total Unrealized PLN P&amp;L</span>
                <strong className={getToneClass(selectedPosition.unrealizedTotalPln)}>
                  {selectedPosition.unrealizedTotalPln !== null ? (
                    <MonetaryValue
                      value={formatMoneyWithCurrency(
                        selectedPosition.unrealizedTotalPln,
                        "PLN",
                        true,
                      )}
                      currency="PLN"
                    />
                  ) : (
                    "Unavailable"
                  )}
                </strong>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
