# Changelog

All notable changes to **Vestra Ledger (`investment-tracker-mvp`)** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-09

### Added
- **Foundation & Multi-Tenant PostgreSQL 18 RLS (`S1`)**:
  - Scaffolded Next.js 16 App Router (TypeScript), Tailwind CSS, Drizzle ORM, Vitest, and Playwright infrastructure (`AGENTS.md`, `package.json`, `next.config.ts`, `vitest.config.ts`, `playwright.config.ts`).
  - Defined role-separated PostgreSQL 18 architecture (`app_migrator`, `app_runtime` with `NOBYPASSRLS`, `app_worker` least-privilege market cache role) and `FORCE ROW LEVEL SECURITY` across all 7 tenant-owned tables (`broker_accounts`, `import_batches`, `transactions`, `user_instrument_overrides`, `user_tags`, `instrument_tags`, `support_consents`) enforced via `withTenantTransaction` (`src/db/rls.ts`, `drizzle/0000_initial.sql`, `drizzle/0001_rls_and_roles.sql`).
  - Added fixed-point `decimal.js` arithmetic (`src/lib/decimal.ts`), RFC 9457 Problem Details error envelopes (`src/lib/errors.ts`), redacted `pino` structured logging (`src/lib/logger.ts`), OpenTelemetry tracing/metrics (`src/lib/telemetry.ts`), feature-flag switches (`src/lib/feature-flags.ts`), OWASP CSV formula neutralization (`src/lib/csv-sanitize.ts`), `/api/health` readiness endpoint, and `AppShell` + `PrivacyProvider` UI shell.
- **Authentication, Invite Gate, 2FA & Consent Guards (`S2`)**:
  - Integrated self-hosted Better Auth with `@node-rs/argon2` (Argon2id), atomic single-use invite-code registration (`POST /api/auth/register`), optional Google OAuth (`FF_GOOGLE_OAUTH`), TOTP 2FA enrollment/challenge with backup codes, and `src/proxy.ts` optimistic session routing + `X-Request-Id` propagation.
  - Implemented `requirePortfolioPrincipal()`, `requireAdmin()`, and `requireDirectUserPrincipal()` (`src/lib/auth-guards.ts`), blocking default admin portfolio reads (`403 ADMIN_CONSENT_REQUIRED`) and enabling time-bounded user consent token issuance/revocation (`/api/auth/consent`).
- **Fixed-Point WAC Ledger Engine & Market Sync Worker (`S3`)**:
  - Built deterministic Weighted Average Cost (WAC) chronological replay engine (`src/features/ledger-engine/wac-replay.ts`) supporting 8-decimal `BUY`, `SELL`, `DIVIDEND`, `WHT`, `FEE`, and cost-basis-invariant `SPLIT` / reverse-split transactions, oversell detection (`422 INSUFFICIENT_HOLDINGS`), and exact algebraic `Price Return (PLN) + FX Impact (PLN) === Total PLN P&L` decomposition.
  - Added Yahoo Finance, CoinGecko, and NBP Table A (with weekend/holiday carry-forward) adapters (`src/features/market-data/`), standalone sync worker (`src/worker/sync-once.ts`), and `WORKER_SECRET`-authenticated `POST /api/internal/sync`.
- **Logical Accounts & Transaction Ledger CRUD (`S4`)**:
  - Added tenant-isolated account and transaction CRUD endpoints (`/api/accounts`, `/api/accounts/[id]`, `/api/transactions`, `/api/transactions/[id]`, `/api/fx/resolve`) with atomic chronological oversell re-validation on edits/deletes and `transaction-ledger` UI honoring Privacy Mode.
- **Instrument Taxonomy Overrides & Portfolio Dashboard (`S5`)**:
  - Added per-user `asset_class` / `exposure_region` overrides and custom tags (`<= 50` chars) via `/api/instruments/*` and `instrument-taxonomy` UI.
  - Delivered `/api/portfolio/summary` and `portfolio-dashboard` UI with dual-currency (Native/PLN) KPI cards, Price vs. FX decomposition, accessible interactive SVG allocation charts, multi-dimensional filters, stale quote fallback badges, and Privacy Mode masking.
- **CSV/XLSX Import Wizard & Safe Export (`S6`)**:
  - Implemented `UNIVERSAL_CSV`, `XTB` (`.xlsx`/`.csv`), `MBANK` (`.csv`), and `CUSTOM_MAPPING` parsers (`exceljs`, `csv-parse`), dry-run preview (`POST /api/import/preview`), atomic deduplicated commit (`POST /api/import/commit`), and OWASP formula-neutralized Universal CSV export (`GET /api/export/csv`) with lossless round-trip import (`csv-import-export` UI).
- **Privacy-by-Design Admin Console & Playwright E2E Suite (`S7`)**:
  - Delivered `/api/admin/*` routes and `admin-console` UI for Global Instrument & `SPLIT` management, Market Data Health telemetry & manual sync triggers, user status/tier/2FA-reset management, invite code generation, consent-verified impersonation start/stop, and read-only `admin_audit_logs` inspection (protected by immutable DB trigger).
  - Added multi-tenant Playwright E2E verification suite (`e2e/`).
- **Documentation & Governance**:
  - Added product specification (`docs/specs/investment-tracker-mvp.md`), Architecture Decision Records (`docs/adr/0001-nextjs-postgres-rls-better-auth.md`, `docs/adr/0002-decimal-wac-ledger-and-market-adapters.md`), and operational runbook (`docs/runbooks/investment-tracker-mvp.md`).

### Changed
- **Canonical Transaction Deduplication (`aeac249`)**: Unified manual ledger entry and CSV/XLSX import deduplication around `computeCanonicalDedupHash` (`src/lib/dedup.ts`), joining `broker_accounts` and `instruments` on import commit and recomputing canonical hashes server-side while ignoring client-supplied hashes.
- **Session Resolution & E2E Server Config (`aeac249`)**: Updated `resolveSessionFromHeaders` (`src/lib/auth-guards.ts`) to inspect session cookies prior to invoking `getAuth()`, returning clean `401 UNAUTHORIZED` Problem Details on unauthenticated API requests, and configured `playwright.config.ts` `webServer` for autonomous verification.
- **Background Sync Kill-Switch (`aeac249`)**: Updated `POST /api/internal/sync` to invoke `runMarketSync` without `force: true` so `FF_BACKGROUND_SYNC_ENABLED=false` halts automated syncs cleanly while preserving `force: true` for explicit Admin manual sync triggers.
- **Telemetry Coverage (`aeac249`)**: Wired all 7 planned OpenTelemetry spans and 5 metrics across hot-path API routes, `withTenantTransaction`, WAC replay, import dry-run/commit, sync worker, and admin consent-denial guards.

### Fixed
- Resolved Zod array DoS advisory (`GHSA-mrhx-c7xc-m3w5`) by upgrading `zod` to `^4.6.6` (`4.6.7` in `package-lock.json`) and enforcing pre-parse `10 MB` raw body (`413`) and `5,000`-row (`422`) limits on `POST /api/import/commit`.
- Fixed non-`ACTIVE` (`SUSPENDED` / `PENDING_APPROVAL`) user SSR access gaps on `/import-export` and `/settings/security`.
- Fixed `/\` backslash open-redirect bypass in `AuthAccessView.tsx` and `src/proxy.ts`.

### Security
- Enforced ZIP EOCD/Central Directory uncompressed size inspection (`<= 50 MB`, `<= 10,000` entries) in `upload-guard.ts` before loading `.xlsx` buffers into `ExcelJS`.
- Added strict `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy` headers in `next.config.ts`.
- Hardened `extractClientIp` (`cf-connecting-ip`, `x-real-ip`, or rightmost trusted `x-forwarded-for` hop), bounded `registerAttempts` eviction (`MAX = 10_000`), and expanded `pino` redaction rules to cover both top-level and nested credential, PII, and monetary keys.
