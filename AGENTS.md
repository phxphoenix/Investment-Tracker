# Vestra Ledger — Investment Tracker MVP (`investment-tracker-mvp`)

## Project Overview
Multi-user, SaaS-ready portfolio ledger built with **Next.js (App Router, TypeScript)**, **React**, **PostgreSQL 18 with Row-Level Security (RLS)**, **Drizzle ORM**, **Better Auth (Argon2id + Invite Gate + TOTP 2FA)**, and **`decimal.js`** fixed-point accounting.

## Canonical Commands (Windows PowerShell: use `npm.cmd`)
- **Install dependencies**: `npm.cmd ci`
- **Database generate SQL**: `npm.cmd run db:generate`
- **Database migrate (`app_migrator` via `DIRECT_DATABASE_URL`)**: `npm.cmd run db:migrate`
- **Database seed (Global Instruments)**: `npm.cmd run db:seed`
- **Typecheck**: `npm.cmd run typecheck` (`tsc --noEmit`)
- **Lint**: `npm.cmd run lint` (`eslint .`)
- **Unit & Postgres RLS integration tests**: `npm.cmd run test` (`vitest run`)
- **Playwright E2E tests**: `npm.cmd run test:e2e` (`playwright test`)
- **Production build**: `npm.cmd run build` (`next build`)
- **Sync worker once**: `npm.cmd run worker:sync-once`

## Architectural & Security Invariants
1. **Strict Multi-Tenant RLS (`AC-3`)**: Every tenant-owned query/mutation MUST run inside `withTenantTransaction(userId, async (tx) => ...)` using `tx` exclusively (never outer `db`). Database runtime connections MUST use `app_runtime` (`NOBYPASSRLS`) and all 7 tenant tables enforce `FORCE ROW LEVEL SECURITY`.
2. **Fixed-Point Arithmetic (`AC-28`)**: Never use JavaScript `number` / IEEE 754 floats or Drizzle `{ mode: "number" }` for quantities, prices, fees, FX rates, split ratios, or P&L. Use `decimal.js` via `src/lib/decimal.ts` and PostgreSQL `NUMERIC(20,8)` / `NUMERIC(18,8)` strings.
3. **Privacy-by-Design Admin (`AC-25`, `AC-27`)**: Administrators have zero default read access to user portfolios (`403 ADMIN_CONSENT_REQUIRED`). Impersonation requires a verified `support_consents` token and writes immutable `admin_audit_logs`.
4. **CSV & File Upload Safety (`AC-16`)**: Neutralize leading `[=+\-@\t\r]` on CSV export using `src/lib/csv-sanitize.ts`, enforce `10 MB` max upload size, and use `exceljs` + `csv-parse` (never legacy `xlsx`).
5. **Observability & Redaction**: Use `src/lib/logger.ts` (`pino`) and never log raw credentials, consent tokens, emails, portfolio monetary balances, or transaction quantities.
