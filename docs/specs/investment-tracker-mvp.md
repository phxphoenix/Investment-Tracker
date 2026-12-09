# Specification: Investment Tracker MVP

- **Slug**: `investment-tracker-mvp`
- **Track**: `greenfield`
- **Context**: `greenfield`
- **Status**: `Ready for Architecture`
- **Date**: `2026-12-09`
- **UI Surface Assessment**: `Visual UI In Scope: true`

---

## 1. Problem Statement & Goal

Retail investors in Poland and Europe frequently hold assets across multiple brokers and tax wrappers (e.g., XTB, mBank eMakler, IKE, IKZE, and cryptocurrency wallets/exchanges) denominated in multiple currencies (PLN, EUR, USD, etc.). Broker statements are fragmented, use incompatible export formats (`.xlsx`, `.csv`), and fail to present a unified view that separates **asset price return** from **foreign-exchange (FX) impact** in the investor's base currency (PLN).

**Goal**: Deliver a multi-user, SaaS-ready web application built around an immutable-history **transaction ledger** (rather than static holding snapshots) that dynamically computes positions, cost basis, realized/unrealized P&L (decomposed into price vs. FX impact), and multi-dimensional portfolio allocations across Stocks, ETFs, and Cryptocurrencies—with strict tenant isolation and Privacy-by-Design administrative boundaries.

---

## 2. Scope Boundaries

### In Scope (MVP)
- **Authentication & Multi-Tenancy**:
  - Email + password authentication (Argon2id or bcrypt hashing), session management, and strict per-user data isolation (`user_id` scoping / PostgreSQL RLS).
  - Optional invite-only registration mode (invite codes or manual admin approval) configurable at deployment/runtime.
  - Optional Google OAuth sign-in and TOTP 2FA enrollment/verification.
- **Logical Broker Accounts**:
  - User-defined logical accounts (e.g., `XTB`, `mBank`, `IKE`, `IKZE`, `Crypto`) with an aggregated `"All"` portfolio view.
- **Transaction Ledger (Core Engine)**:
  - Dynamic calculation of holdings, average purchase price, and P&L from ledger entries (no manually edited static holdings).
  - Support for multiple purchase lots of the same instrument and fractional quantities (up to 8+ decimal places for crypto and fractional shares).
  - MVP transaction types: `BUY`, `SELL`, `DIVIDEND`, `WHT` (Withholding Tax), `FEE` (Fee/Commission), `SPLIT` (Split / Reverse Split).
  - Transaction attributes: timestamp (date & time), instrument (`ISIN` + `ticker`), quantity, unit price, transaction currency, FX rate to base currency (`PLN`) on transaction date, commission/fee, and logical account/broker.
- **Instrument Dictionary, Taxonomy & Custom Tags**:
  - Central global instrument dictionary with per-user taxonomy overrides.
  - Dimensions: Asset Class (`ETF`, `Stocks`, `Cryptocurrencies`, `Bonds`, `Commodities`, `Cash`), Market/Exchange MIC (`XWAR`/GPW, `XETR`/Xetra, `XLON`/LSE, `XNYS`/NYSE, `XNAS`/NASDAQ, `CRYPTO`), Listing Country vs. Exposure Country/Region (e.g., Xetra-listed ETF in Germany providing US or All-World exposure), Instrument Currency (`PLN`, `EUR`, `USD`, etc.), and Custom User Tags (e.g., `retirement`, `dividend`).
- **Data Import & Export**:
  - Universal flat CSV export & import of full transaction history for backup/migration.
  - Interactive CSV column mapping wizard.
  - Built-in broker import presets (pending Q3 confirmation: XTB `.xlsx`/`.csv` and mBank `.csv`).
  - Deterministic deduplication (idempotency hash over canonical transaction fields) so overlapping date-range re-imports do not duplicate entries.
  - CSV/spreadsheet formula injection neutralization on export and safe parsing on import.
- **Portfolio Analytics & Privacy Mode**:
  - Portfolio valuation in base currency (`PLN`) and native instrument currency.
  - P&L breakdown separating **Price Return** vs. **FX Impact**, and **Realized P&L** (closed lots/positions) vs. **Unrealized P&L** (open positions).
  - Allocation charts and multi-dimensional filtering (by asset class, market/MIC, exposure country/region, currency, broker/account, and custom user tag).
  - One-click **Privacy Mode** toggle masking monetary amounts while preserving percentage weights and percentage returns.
- **Centralized Market Data & FX Sync**:
  - Adapter Pattern decoupling domain logic from market data providers.
  - Scheduled background cache worker fetching quotes for the deduplicated set of active tickers across all users (e.g., every 15–60 minutes during market hours) and daily NBP Table A FX rates (`api.nbp.pl`), rather than synchronous per-request scraping.
- **Privacy-by-Design Administrator Console**:
  - Zero default read access to user portfolios, balances, or transactions.
  - Permitted operations: Global Instrument Dictionary & corporate actions (`SPLIT`) management, Market Data Health Monitoring, User Access Management (activate/suspend, invite codes, Free/Pro plan flags, 2FA reset), and optional time-boxed, consent-based impersonation with mandatory immutable audit logging.

### Out of Scope (Non-Goals / Deferred to Phase 2)
- Position transfers between logical accounts (`TRANSFER_IN` / `TRANSFER_OUT`).
- Money-Weighted Return (`XIRR`) and Time-Weighted Return (`TWR`) performance series.
- FIFO lot queue & Polish PIT-38 tax report generation (unless Q4 selects FIFO in MVP; default recommendation is Weighted Average Cost for MVP).
- Historical portfolio value time-series charts (daily/monthly equity curve snapshots).
- Automated portfolio rebalancing recommendations & target weight drift alerts.
- Dedicated Dividend Analytics module (Yield on Cost, forward dividend calendar).
- Non-market / manually valued assets (real estate, private equity, P2P loans, physical gold tracking).
- Live broker API auto-sync (OAuth/API key scraping against XTB/mBank portals) and automated trade execution.
- Payment gateway / billing checkout integration for Free vs. Pro tiers (MVP tracks plan flag only).

### UI Surface Assessment
- **Visual UI In Scope**: `true`
- **Candidate UI Modules**:
  - `auth-access` (`Authentication, Invite Gate & 2FA Settings`)
  - `portfolio-dashboard` (`Portfolio Overview, P&L Decomposition, Allocation Charts & Privacy Mode`)
  - `transaction-ledger` (`Transaction Ledger, Logical Account Switcher & Entry Modal`)
  - `csv-import-export` (`CSV/XLSX Import Wizard, Column Mapper & Universal Export`)
  - `instrument-taxonomy` (`Instrument Dictionary Browser, User Overrides & Custom Tags`)
  - `admin-console` (`Privacy-by-Design Admin Console, Data Health & Audit Logs`)

---

## 3. Actors, Permissions & Security Boundaries

| Actor | Permitted Capabilities | Restricted / Denied Actions |
|---|---|---|
| **Unauthenticated Visitor** | View landing/login/registration screens; submit login, registration (subject to invite-only setting), or password-reset requests; complete OAuth callback. | Any access to portfolio, transaction, instrument override, export, or admin routes (`401 Unauthorized` / redirect to login). |
| **Authenticated User (Owner)** | Full CRUD on own logical accounts, transactions, CSV imports/exports, user-level instrument overrides, custom tags, and own 2FA/profile settings; read-only view of Global Instrument Dictionary & cached market prices. | Read, modify, export, or delete any other user's accounts, transactions, tags, or overrides (`403 Forbidden` or `404 Not Found` via tenant-scoped query/RLS); mutate Global Instrument Dictionary or access `/admin` (`403 Forbidden`). |
| **Administrator (Privacy by Design)** | Manage Global Instrument Dictionary & global corporate actions (`SPLIT`); view Market Data Health Monitoring (stale tickers, sync job status, provider error counts); manage user accounts (activate/suspend, generate invite codes, toggle Free/Pro plan, trigger 2FA reset); initiate consent-based impersonation when explicitly authorized by a user-generated consent token. | **Zero default access** to any user's portfolio balances, holdings, transactions, or CSV exports (`403 Forbidden` unless a valid, unexpired, user-issued consent token is active and logged). Cannot delete immutable admin audit logs. |
| **Background Sync Worker** | Read deduplicated list of active `(ticker, mic, asset_class)` and currencies; write cached quotes, FX rates, and sync health telemetry to shared market data tables. | Cannot read user transaction histories, user balances, or PII. |

### Key Security Boundaries
1. **Strict Tenant Isolation**: Every user-owned table carries `user_id` and enforces tenant isolation at both application query scope and database policy layer (PostgreSQL RLS when Postgres is selected in Q2).
2. **Privacy-by-Design Impersonation**: An admin can inspect a user's workspace only after the target user explicitly generates a short-lived, revocable support consent token; both grant and every impersonated session action write an immutable entry to `admin_audit_logs` (`admin_id`, `target_user_id`, `consent_id`, `action`, `timestamp`, `ip_hash`).
3. **Authentication & Brute-Force Hardening**: Passwords hashed with Argon2id (or bcrypt cost >= 12); login, registration, and 2FA verification endpoints protected by rate limiting; session cookies `HttpOnly`, `Secure`, `SameSite=Lax`.
4. **CSV / Spreadsheet Safety**: Exported CSV cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` are neutralized (e.g., prefixed safely or escaped per OWASP CSV injection guidance) so opening exports in Excel/LibreOffice cannot execute formulas. Uploaded files validate MIME/extension, enforce size limits, and parse strictly as data without macro/formula evaluation.

---

## 4. User Journeys / Functional Flows

### 4.1 Primary Flows
1. **Onboarding & Account Setup**:
   - User registers (entering an invite code if invite-only mode is enabled) -> verifies email/2FA (if enabled) -> creates logical accounts (`XTB`, `mBank IKE`, `Crypto`) -> lands on empty dashboard with prompt to add first transaction or import CSV.
2. **Manual Transaction Entry & Dynamic Position Calculation**:
   - User opens `transaction-ledger`, selects a logical account, chooses transaction type (`BUY`, `SELL`, `DIVIDEND`, `WHT`, `FEE`, `SPLIT`), picks an instrument from the dictionary (by ticker or ISIN), enters date/time, quantity, unit price, currency, FX rate to PLN (auto-filled from NBP cache for that date if available, editable by user), and fee.
   - Ledger saves entry atomically and dynamically recomputes open quantity, average cost basis (in instrument currency and PLN), realized P&L (on `SELL`), and dividend/fee net cashflows.
3. **CSV / Broker Import with Column Mapping & Deduplication**:
   - User uploads a CSV (or XTB `.xlsx` if Q3 Option A is selected) -> chooses a preset (`Universal CSV`, `XTB`, `mBank`) or maps columns manually in `csv-import-export`.
   - System executes a dry-run preview showing: `N` valid new rows, `M` duplicate rows skipped (matched by deterministic idempotency hash), and `K` invalid rows with line-level reasons.
   - User confirms import -> valid new rows are committed in a single database transaction.
4. **Portfolio Analytics, Filtering & Privacy Mode**:
   - User views `portfolio-dashboard` scoped to `"All"` or a specific logical account.
   - Dashboard displays Total Portfolio Value (PLN), Total Cost Basis (PLN), Unrealized P&L and Realized P&L decomposed into **Price Return** and **FX Impact**, plus allocation charts (Asset Class, MIC, Exposure Country/Region, Currency, Broker, Custom Tag).
   - Clicking a chart segment or filter chip filters both allocations and the underlying holdings/positions table.
   - Toggling **Privacy Mode** immediately masks all monetary amounts (`*** PLN`, `•••`) across dashboard KPIs, tables, and tooltips while keeping percentages (`%` allocation, `%` return) visible.
5. **User Instrument Overrides & Custom Tags**:
   - User views an instrument in `instrument-taxonomy`, overrides its `asset_class` or `exposure_region` for their own portfolio view, and attaches custom tags (`retirement`, `dividend`). Other users still see the global defaults.
6. **Market Data Background Sync & Admin Operations**:
   - Scheduler periodically collects unique active tickers across all users, fetches prices via the configured adapter (Stocks/ETFs, Crypto) and daily NBP Table A FX rates, and updates the central price cache + sync health log.
   - Admin uses `admin-console` to inspect failed/stale tickers, manage global instruments or publish a `SPLIT` corporate action, manage user status/invites, and—only with explicit user consent—audit-logged support impersonation.

### 4.2 Edge & Error Flows
- **Oversell Attempt**: User attempts to submit or import a `SELL` whose quantity exceeds currently held units in that logical account as of that transaction timestamp -> rejected with explicit `422` validation error (`INSUFFICIENT_HOLDINGS`), leaving ledger unchanged.
- **Duplicate Re-Import**: User re-imports an overlapping broker export -> matching rows are flagged as duplicates via deterministic hash and skipped without error; new rows in the file are imported cleanly.
- **Weekend / Holiday FX Rate**: Transaction occurs on a Saturday or Polish bank holiday when NBP publishes no Table A rate -> system automatically resolves the most recent prior business day's NBP Table A rate and marks the rate source (`NBP_CARRY_FORWARD`) while allowing manual user override.
- **Stale or Unavailable Market Price**: External quote provider fails or rate-limits -> dashboard displays the last cached price with a visible `Stale (last updated HH:MM)` badge rather than failing the page or showing zero.
- **Split / Reverse Split Execution**: A `SPLIT` transaction (e.g., `4:1` or `1:10` reverse split) adjusts held share quantity and scales average unit cost inversely so total cost basis remains invariant (within fixed-point rounding precision).
- **CSV Formula Injection**: Imported or manually entered note/tag containing `=CMD|'/C calc'!A0` is stored safely and escaped on CSV export so spreadsheets treat it as plain text.
- **Unauthorized Cross-Tenant or Admin Portfolio Access**: Requesting another user's transaction ID or invoking user portfolio endpoints as Admin without an active consent token returns `403 Forbidden` (or `404` for non-enumerable resources) and logs an access-denied event.

---

## 5. Acceptance Criteria (Traceability Source)

### Authentication, Multi-Tenancy & Isolation
- **AC-1 (Happy Path — Registration & Login)**: Given a valid email, strong password (or Google OAuth callback), and a valid invite code when invite-only mode is enabled, When a visitor registers and logs in, Then the system creates an active user record with an Argon2id/bcrypt password hash and issues an `HttpOnly`, `Secure`, `SameSite=Lax` session.
- **AC-2 (Validation / Error — Invite-Only Enforcement)**: Given invite-only registration mode is enabled, When a visitor submits registration without an invite code or with an already-used/expired invite code, Then registration is rejected with HTTP `403` or `422` and no user record is created.
- **AC-3 (AuthZ / Security Boundary — Cross-Tenant Isolation)**: Given User A owns logical account `acc-a` and transaction `tx-a`, When User B requests `GET/PATCH/DELETE` on `acc-a` or `tx-a` (via API or direct URL), Then the server denies access (`403` or `404`) and enforces tenant isolation at both application and database layers (RLS when PostgreSQL is active).
- **AC-4 (Happy Path — Optional 2FA Verification)**: Given a user has TOTP 2FA enabled, When they submit valid primary credentials, Then full session access is withheld until a valid TOTP code is verified (or recovery/admin-reset flow is completed).

### Logical Accounts & Transaction Ledger
- **AC-5 (Happy Path — Logical Accounts & "All" Aggregation)**: Given a user creates logical accounts (`XTB`, `mBank`, `IKE`, `Crypto`) and records transactions in each, When the user selects a specific account or `"All"`, Then holdings and P&L reflect only that account's ledger entries or the exact union across all user accounts respectively.
- **AC-6 (Happy Path — Multi-Lot Buy & Fractional Shares)**: Given a user records two `BUY` transactions for the same instrument at different prices and fractional quantities (e.g., `0.12345678 BTC` and `0.25000000 BTC`, or `1.5432` fractional ETF shares), When the ledger computes the open position, Then total quantity equals the exact fixed-point sum and average unit cost reflects the lot-weighted cost basis plus fees (per selected Q4 method).
- **AC-7 (Happy Path — Sell, Realized P&L, Dividend, WHT, Fee)**: Given an open position in an instrument, When the user records `SELL`, `DIVIDEND`, `WHT`, and `FEE` transactions with transaction currency and PLN FX rates, Then `SELL` reduces open quantity and records realized P&L (price + FX components), while `DIVIDEND`, `WHT`, and `FEE` are reflected accurately in net cashflow / total return metrics.
- **AC-8 (Happy Path — Split / Reverse Split)**: Given a user holds `10` units at `100.00 USD` unit cost, When a `SPLIT` transaction (`4:1`) is recorded, Then open quantity updates to `40` units and average unit cost scales to `25.00 USD`, preserving total cost basis (`1000.00 USD`).
- **AC-9 (Validation / Error — Oversell & Invalid Input Rejection)**: Given a user holds `5.0` units of `CDR.WA` in account `XTB`, When the user submits a `SELL` for `6.0` units (or submits negative quantity, negative price, or unknown currency), Then the request fails with HTTP `422` and a field-level validation error, and the ledger state remains unmodified.

### Instrument Dictionary, Taxonomy & Custom Tags
- **AC-10 (Happy Path — Global Taxonomy & User Override)**: Given global instrument `EUNL.DE` has default asset class `ETF`, MIC `XETR`, listing country `DE`, and exposure region `Developed World`, When User A overrides exposure region to `Global Equity` and adds custom tags `["retirement", "core"]`, Then User A's dashboard groups `EUNL.DE` under `Global Equity` and tag `retirement`, while User B still sees `Developed World` and no tags from User A.
- **AC-11 (Validation / Error — Taxonomy Integrity)**: Given an instrument override or tag form, When a user submits an invalid asset class or empty/oversized tag (>50 chars), Then the system rejects the mutation with HTTP `422`.

### Data Import, Export & Deduplication
- **AC-12 (Happy Path — Universal CSV Export & Round-Trip Import)**: Given a user has recorded transactions across all 6 MVP types (`BUY`, `SELL`, `DIVIDEND`, `WHT`, `FEE`, `SPLIT`), When the user exports Universal CSV and imports that CSV into a clean account/user workspace, Then every transaction restores with identical dates, ISIN/tickers, fractional quantities, prices, currencies, FX rates, fees, and logical account names.
- **AC-13 (Happy Path — Column Mapping & Broker Presets)**: Given a user uploads a CSV file (or XTB `.xlsx`/`.csv` / mBank `.csv` if included via Q3), When the user selects a preset or maps file columns to canonical ledger fields in the Import Wizard, Then the dry-run preview accurately displays parsed rows, resolved instruments, and currency/FX mappings before committing.
- **AC-14 (Happy Path — Deterministic Deduplication)**: Given a user already imported transactions for `2026-01-01` through `2026-06-30`, When the user imports an overlapping file covering `2026-06-01` through `2026-09-30`, Then rows matching existing canonical deduplication hashes (`date + ticker + type + quantity + price + account`) are skipped and reported as duplicates, while only net-new rows from `2026-07-01` onward are inserted.
- **AC-15 (Validation / Error — Partial Row Validation & Atomic Rollback Option)**: Given an uploaded import file contains malformed dates or non-numeric prices on specific rows, When dry-run validation executes, Then offending rows are highlighted with line numbers and error reasons and cannot be silently inserted as corrupted data.
- **AC-16 (Security Boundary — CSV Formula Injection Neutralization)**: Given a transaction note, account name, or tag begins with `=`, `+`, `-`, `@`, `\t`, or `\r` (e.g., `=HYPERLINK("http://evil","click")`), When the user exports transactions to CSV, Then the exported field is neutralized against spreadsheet formula execution without corrupting data on re-import.

### Portfolio Analytics & Privacy Mode
- **AC-17 (Happy Path — Dual-Currency Valuation)**: Given a user holds a USD-denominated US stock bought at `USD/PLN = 4.00` and currently valued at `USD/PLN = 3.80`, When the dashboard renders, Then the holding displays both its native USD value/return and its base PLN value/return.
- **AC-18 (Happy Path — Price Return vs. FX Impact Decomposition)**: Given an open position has asset price appreciation in USD and currency depreciation in `USD/PLN`, When the analytics engine computes PLN P&L, Then total PLN unrealized P&L equals `Price Return (PLN) + FX Impact (PLN)` with both components displayed separately and summing exactly to total PLN P&L (within 0.01 PLN rounding tolerance).
- **AC-19 (Happy Path — Realized vs. Unrealized P&L Separation)**: Given a user buys `10` shares, sells `4` shares at a profit, and holds `6` shares, When viewing portfolio summary, Then Realized P&L reflects only the closed `4` shares (plus realized dividends/fees per accounting rules) and Unrealized P&L reflects only the open `6` shares.
- **AC-20 (Happy Path — Multi-Dimensional Allocation & Filtering)**: Given a portfolio spanning `ETF`, `Stocks`, and `Cryptocurrencies` across `XWAR`, `XETR`, `XNYS`, and `CRYPTO`, When the user filters by `Exposure Country = US` or `Custom Tag = retirement` or clicks a chart slice, Then allocation percentages, KPI totals, and position tables recalculate dynamically to reflect only matching positions.
- **AC-21 (Happy Path — Privacy Mode Toggle)**: Given the dashboard or ledger is displaying monetary balances (e.g., `125,430.50 PLN`), When the user clicks the Privacy Mode toggle, Then all monetary currency figures, unit prices, and cash P&L amounts are masked across views while percentage portfolio weights and percentage returns remain visible.
- **AC-22 (Happy Path — NBP Weekend/Holiday FX Carry-Forward)**: Given a transaction date falls on a weekend or Polish holiday with no NBP Table A publication, When the system auto-resolves the transaction-date FX rate, Then it selects the latest prior NBP Table A business-day rate and flags the rate source for transparency.

### Market Data Cache & Adapter Layer
- **AC-23 (Happy Path — Scheduled Centralized Price & FX Sync)**: Given 50 users hold overlapping instruments (`CDR.WA`, `EUNL.DE`, `AAPL`, `BTC`), When the background sync worker runs, Then it queries external adapters once per unique active `(ticker, mic, asset_class)` and currency pair rather than issuing per-user duplicate requests, persisting timestamped quotes in the central cache.
- **AC-24 (Resilience — Stale / Failed Provider Fallback)**: Given an external market data provider returns HTTP `429`/`503` or times out during a scheduled sync, When a user loads the portfolio dashboard, Then the UI still renders using the most recent cached price with an explicit stale-data timestamp warning, and the failure is recorded in Admin Data Health telemetry.

### Privacy-by-Design Admin Console
- **AC-25 (AuthZ / Security Boundary — Admin Zero Default Portfolio Access)**: Given an authenticated Administrator without an active user consent token, When the Administrator navigates to admin routes or attempts to query any user's portfolio, holdings, or transactions via API, Then portfolio/transaction access is denied (`403 Forbidden`); only global dictionary, market health, and user-access metadata endpoints succeed.
- **AC-26 (Happy Path — Admin Dictionary, Split & Access Management)**: Given an authenticated Administrator in `admin-console`, When the Admin adds/updates a global instrument, schedules a global `SPLIT` metadata entry, suspends a user, generates an invite code, or resets a user's 2FA, Then the action persists and writes an immutable entry to `admin_audit_logs`.
- **AC-27 (AuthZ / Audit — Consent-Based Impersonation)**: Given User A generates a time-limited support consent token, When an Administrator starts an impersonation session using that token, Then the Admin receives temporary read/support access strictly scoped to User A until expiry or revocation, an active impersonation banner is shown, and every viewed/modified endpoint writes an immutable `admin_audit_logs` record.

### Numerical Precision Invariant
- **AC-28 (Invariant — Fixed-Point Decimal Arithmetic)**: Given any quantity, unit price, fee, FX rate, split ratio, or P&L calculation, When stored in the database and computed in backend/frontend analytics, Then all monetary and share calculations execute using exact fixed-point decimal types/libraries with **zero IEEE 754 binary floating-point arithmetic**, preventing binary rounding drift (e.g., `0.1 + 0.2 === 0.3`).

---

## 6. Data, Migration & Non-Functional Requirements

### Data & Schema Requirements
- **Core Entities (Conceptual)**:
  - `users` (`id`, `email`, `password_hash`, `role` [`USER`, `ADMIN`], `status` [`ACTIVE`, `SUSPENDED`, `PENDING_APPROVAL`], `plan_tier` [`FREE`, `PRO`], `totp_secret_encrypted`, `totp_enabled`, `created_at`)
  - `invite_codes` (`id`, `code_hash`, `created_by`, `used_by`, `expires_at`, `used_at`)
  - `accounts` (`id`, `user_id`, `name`, `broker_preset`, `currency`, `created_at`)
  - `instruments` (`id`, `isin`, `ticker`, `mic`, `name`, `asset_class`, `listing_country`, `exposure_region`, `currency`, `is_active`)
  - `user_instrument_overrides` (`id`, `user_id`, `instrument_id`, `asset_class_override`, `exposure_region_override`, `tags_json` or normalized `user_tags` + `instrument_tags`)
  - `transactions` (`id`, `user_id`, `account_id`, `instrument_id`, `type`, `executed_at`, `quantity` `NUMERIC(20,8)`, `unit_price` `NUMERIC(20,8)`, `currency`, `fx_rate_to_pln` `NUMERIC(18,8)`, `fx_source`, `fee` `NUMERIC(20,8)`, `split_ratio` `NUMERIC(18,8)`, `dedup_hash`, `notes`, `created_at`)
  - `market_prices` (`instrument_id`, `price` `NUMERIC(20,8)`, `currency`, `fetched_at`, `provider`, `status`)
  - `fx_rates` (`currency_pair`, `rate_date`, `rate` `NUMERIC(18,8)`, `source` [`NBP_TABLE_A`, `MANUAL`], `fetched_at`)
  - `support_consents` & `admin_audit_logs` (append-only audit trail for admin actions & consent-based impersonation).
- **Precision Standard**: Database columns use `NUMERIC`/`DECIMAL` (never `FLOAT`/`REAL`/`DOUBLE`). Application layer uses fixed-point decimal arithmetic (`decimal.js`/`big.js` in TS or `decimal.Decimal` in Python).

### Performance & Reliability
- **Dashboard Latency**: Portfolio overview calculation and render for up to 5,000 ledger transactions completes in `< 500 ms` p95 using cached market prices/FX rates (zero synchronous external API calls on dashboard load).
- **Idempotency & Atomicity**: Bulk CSV imports commit atomically (or per validated batch as configured) with unique `(user_id, dedup_hash)` constraint preventing duplicate transactions under concurrent uploads.
- **Scheduler Resilience**: Market data sync jobs use exponential backoff, per-provider rate-limit awareness, and partial-failure isolation (one failing ticker does not abort remaining tickers or FX sync).

### Security & Privacy
- **Multi-Tenant Isolation**: Enforced at ORM/service layer AND PostgreSQL Row-Level Security (`SET LOCAL app.current_user_id`) if Postgres is chosen.
- **Input & File Validation**: Strict schema validation (Zod/Pydantic), max upload file size enforcement (e.g., 10 MB), spreadsheet parser hardening, and OWASP CSV formula injection neutralization.
- **Secrets & Redaction**: API keys, OAuth secrets, and TOTP keys stored encrypted/via env vars; zero PII, tokens, or portfolio figures written to application logs.

### Observability & Accessibility
- **Observability**: Structured JSON logs with request correlation IDs, market data sync metrics (tickers synced, failures, stale count, last NBP fetch), and immutable `admin_audit_logs`.
- **Accessibility & UX**: Responsive layout (desktop + mobile), WCAG 2.1 AA keyboard navigation and contrast, accessible table headers and text alternatives for allocation charts, and persistent Privacy Mode state across session navigation.

---

## 7. Open Questions (Resolved)

All 5 blocking architectural and product decisions were confirmed by the stakeholder prior to `ARCHITECTURE`:

1. **Q1 — Primary Tech Stack**: **Resolved (Option A)** — **Next.js (App Router, TypeScript) + React** fullstack monolith + TypeScript background sync worker.
2. **Q2 — Database & Auth Provider**: **Resolved (Option A)** — **PostgreSQL with Row-Level Security (RLS)** + **Drizzle ORM** + **Better Auth / Auth.js** (Argon2id/bcrypt, invite-only gate, optional Google OAuth, TOTP 2FA).
3. **Q3 — MVP Broker Import Scope**: **Resolved (Option A)** — **Universal CSV export/import + interactive column mapping wizard + built-in XTB (`.xlsx`/`.csv`) and mBank (`.csv`) parser presets** in MVP.
4. **Q4 — MVP Cost-Basis Accounting Method**: **Resolved (Option A)** — **Weighted Average Cost (WAC)** per instrument & logical account in MVP; FIFO lot-queue & PIT-38 tax reporting deferred to Phase 2.
5. **Q5 — Market Data Provider & Background Sync Mechanism**: **Resolved (Option A)** — **Free/OSS adapters behind the Adapter Pattern** (Yahoo Finance `yahoo-finance2` for Stocks/ETFs, CoinGecko/Binance Public API for Crypto, and **NBP API `api.nbp.pl` Table A** for PLN FX rates) orchestrated by a scheduled background worker/cron ($0 MVP external API cost).
6. **Smart UI Scope Gate**: **Accepted** — Interactive HTML5 + Tailwind CSS UI mockups generated via `sdlc-designer` (`UI_PROTOTYPING`) prior to implementation.
