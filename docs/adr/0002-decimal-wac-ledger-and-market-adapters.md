# ADR-0002: Fixed-Point Decimal WAC Ledger, Price/FX P&L Decomposition, Market Data Adapters, and Safe CSV/XLSX Ingestion

- **Status**: Accepted
- **Date**: 2026-12-09
- **Related Spec**: `docs/specs/investment-tracker-mvp.md`

## Context
Portfolio accounting across Stocks, ETFs, and 8-decimal Cryptocurrencies (`AC-6`, `AC-28`) requires deterministic fixed-point precision, dynamic replay from immutable transactions rather than mutable static holding counters, Weighted Average Cost (WAC) basis per `(account_id, instrument_id)` (Q4), separate attribution of native asset Price Return vs. PLN FX Impact (`AC-18`), resilient $0-cost market data & NBP FX fetching with weekend/holiday carry-forward (Q5, `AC-22`, `AC-23`, `AC-24`), and safe CSV/XLSX import/export with deduplication and OWASP formula neutralization (`AC-12`–`AC-16`, Q3).

## Decision
1. **End-to-End Fixed-Point Decimal Arithmetic (`AC-28`)**
   - Store all quantities, prices, and fees in PostgreSQL `NUMERIC(20,8)` and FX rates and split ratios in `NUMERIC(18,8)`.
   - Keep Drizzle ORM's default string mapping (`numeric(...)` without `{ mode: "number" }`) so values never pass through IEEE 754 `number` during serialization.
   - Perform all domain, worker, and UI arithmetic using `decimal.js` (`Decimal.clone({ precision: 28, rounding: Decimal.ROUND_HALF_UP })`). Monetary display values round to 2 decimal places (`0.01`) only at the final presentation projection while preserving 8+ decimal intermediate precision for fractional shares, crypto quantities, and unit cost bases.

2. **Immutable-History Weighted Average Cost (WAC) & Price/FX Decomposition**
   - Replay transactions deterministically in `(executed_at ASC, created_at ASC, id ASC)` order scoped per `(account_id, instrument_id)` (and aggregate across user accounts for `"All"` view):
     - **`BUY`**: Increases `heldQty += q`, `costBasisNative += q * unitPrice + fee`, `costBasisPln += (q * unitPrice + fee) * fxRateToPln`. `avgUnitCostNative = costBasisNative / heldQty`; `avgUnitCostPln = costBasisPln / heldQty`.
     - **`SELL`**: Validates `q <= heldQty` at that exact timeline point (rejecting oversells anywhere in history—including retroactive edits—with `422 INSUFFICIENT_HOLDINGS`). Reduces basis proportionally (`proportion = q / heldQty`, `soldCostNative = costBasisNative * proportion`, `soldCostPln = costBasisPln * proportion`), records proceeds (`proceedsNative = q * unitPrice - fee`, `proceedsPln = proceedsNative * fxRateToPln`), and realizes capital P&L (`realizedTotalPln += proceedsPln - soldCostPln`).
     - **`SPLIT`**: Scales `heldQty = heldQty * splitRatio` (`new / old`, e.g., `4` for `4:1`, `0.1` for `1:10`) while keeping `costBasisNative` and `costBasisPln` invariant (`AC-8`).
     - **`DIVIDEND` / `WHT` / `FEE`**: Recorded in `realizedCashflowNative` / `realizedCashflowPln` (`+DIVIDEND`, `-WHT`, `-FEE`) without altering open share quantity; net dividend/fee cashflows aggregate cleanly into total realized return (`realizedCapitalPnlPln + dividendNetPln - feesPln`).
   - **Exact Price Return vs. FX Impact Identity (`AC-18`)**:
     - For any open position (`heldQty > 0`, `costBasisNative > 0`, `effectiveEntryFx = costBasisPln / costBasisNative`) valued at `(currentPriceNative, currentFx)`:
       - `marketValueNative = heldQty * currentPriceNative`
       - `marketValuePln = marketValueNative * currentFx`
       - `unrealizedTotalPln = marketValuePln - costBasisPln`
       - `unrealizedPriceReturnPln = (marketValueNative - costBasisNative) * currentFx`
       - `unrealizedFxImpactPln = (costBasisNative * currentFx) - costBasisPln`
     - Algebraically, `unrealizedPriceReturnPln + unrealizedFxImpactPln === unrealizedTotalPln` holds identically before display rounding (and within `<= 0.01 PLN` after rounding). The exact symmetric formula applies to realized `SELL` lots using `exitFx = tx.fxRateToPln`.

3. **Market Data & NBP FX Adapters (`MarketDataAdapter` / `FxRateAdapter`)**
   - Decouple domain and worker orchestration behind typed interfaces:
     - `YahooFinanceAdapter` (`yahoo-finance2`) for `Stocks`, `ETF`, `Bonds`, and `Commodities`.
     - `CoinGeckoCryptoAdapter` (with Binance public REST fallback) for `Cryptocurrencies`.
     - `NbpTableAAdapter` (`https://api.nbp.pl/api/exchangerates/rates/a/{code}/{start}/{end}/?format=json`) for PLN FX rates.
   - Enforce `AbortSignal.timeout(8_000)`, exponential backoff with jitter on transient `429`/`5xx`, and per-ticker partial-failure isolation (`Promise.allSettled`) logging runs into `market_sync_logs` (`AC-23`, `AC-24`).
   - **NBP Carry-Forward (`AC-22`)**: Query `fx_rates` for `rate_date <= txDate ORDER BY rate_date DESC LIMIT 1`. When `rate_date < txDate`, tag `fx_source = 'NBP_CARRY_FORWARD'`; when `rate_date === txDate`, tag `'NBP_TABLE_A'`; for `PLN`, return `'1.00000000'` (`'IDENTITY_PLN'`).
   - **Stale Fallback (`AC-24`)**: Portfolio valuation always reads cached `market_prices` and `fx_rates` with zero synchronous external calls during dashboard loads; entries older than `STALE_QUOTE_MINUTES` (default `90`) or marked `ERROR` trigger `isStale: true` badges without failing the response.

4. **Safe CSV/XLSX Import, Deterministic Deduplication & OWASP Export Neutralization**
   - Enforce a `10 MB` max upload limit and strict MIME/extension allowlist (`.csv`, `.xlsx`).
   - Parse CSV via streaming `csv-parse` and `.xlsx` via `exceljs` (explicitly avoiding legacy `xlsx@0.18.5` due to unpatched prototype-pollution and ReDoS advisories).
   - Provide built-in presets (`UNIVERSAL_CSV`, `XTB`, `MBANK`) plus an interactive `CUSTOM_MAPPING` wizard (`AC-13`) executing a dry-run preview classifying rows into `newRows`, `duplicateRows`, and `invalidRows` with line numbers (`AC-15`).
   - Compute deterministic `dedup_hash = SHA-256(lowercase(accountName) | isoUtcSeconds(executedAt) | type | canonicalInstrumentKey | fixed8(quantity) | fixed8(unitPrice) | currency | fixed8(fee))` backed by `UNIQUE (user_id, dedup_hash)` (`AC-14`).
   - **OWASP CSV Formula Neutralization (`AC-16`)**: On Universal CSV export, prefix any cell whose raw value starts with `=`, `+`, `-`, `@`, `\t`, or `\r` with a single leading apostrophe `'`. On Universal CSV re-import (`AC-12`), detect and strip the single neutralization apostrophe when immediately followed by `[=+\-@\t\r]` so exported safety records round-trip losslessly.

## Alternatives Considered
1. **FIFO Lot Queue in MVP**:
   - *Pros*: Directly feeds Polish PIT-38 tax forms.
   - *Cons*: Significantly increases lot-splitting edge cases across retroactive edits and broker imports; deferred to Phase 2 per stakeholder Q4 decision while WAC delivers accurate holdings and cost basis in MVP.
2. **Legacy `xlsx` (SheetJS OSS) npm package**:
   - *Pros*: Popular `.xlsx` parser.
   - *Cons*: Unpatched High-severity prototype-pollution & ReDoS CVEs in npm `0.18.5`. Rejected in favor of `exceljs`.
3. **Native JavaScript `number` with integer minor units (`grosze`/`cents`)**:
   - *Pros*: Fast integer math for fiat.
   - *Cons*: Breaks on 8-decimal crypto (`0.00000001 BTC`), 10-decimal split ratios, and sub-cent unit prices. Rejected in favor of `decimal.js` + `NUMERIC(20,8)`.

## Consequences
- **Positive**: Zero IEEE 754 drift, exact algebraic `Price Return + FX Impact === Total P&L` identity, deterministic re-import idempotency, $0 upstream API costs, and resilient dashboard rendering (`< 500 ms` p95).
- **Trade-offs & Risks**: Replay complexity scales linearly with transaction count per user (`O(N)` over up to 5,000 rows takes `< 15 ms` in Node.js with `decimal.js`), requiring indexed `(user_id, executed_at)` reads and future Phase 2 snapshot caching if accounts exceed 50k+ rows. Free market APIs (`yahoo-finance2`, CoinGecko) can throttle or change schemas; Adapter Pattern + `market_sync_logs` monitoring isolate impact.
- **Compliance / Guardrails**: Automated tests must assert `0.1 + 0.2 === 0.3` precision (`AC-28`), `Price + FX === Total` across multi-currency lots (`AC-18`), `422` retroactive oversell rejection (`AC-9`), `4:1` and `1:10` split invariants (`AC-8`), NBP weekend carry-forward (`AC-22`), concurrent duplicate CSV insert safety (`AC-14`), and formula injection neutralization round-trip (`AC-16`).
