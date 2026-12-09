# ADR-0001: Next.js App Router Monolith, PostgreSQL RLS with Drizzle ORM, and Better Auth

- **Status**: Accepted
- **Date**: 2026-12-09
- **Related Spec**: `docs/specs/investment-tracker-mvp.md`

## Context
Investment Tracker MVP is a multi-user SaaS-ready web application serving Polish and European retail investors managing portfolios across multiple brokers and currencies. The architecture must guarantee:
1. End-to-end TypeScript contracts across UI, API Route Handlers, domain calculations, and background sync jobs (Q1: Next.js App Router + React + TypeScript background worker).
2. Strict multi-tenant isolation enforced at both the application layer and PostgreSQL database layer (`AC-3`, Q2).
3. Self-hosted authentication supporting Argon2id password hashing, invite-only registration gating, optional Google OAuth, and optional TOTP 2FA (`AC-1`, `AC-2`, `AC-4`, Q2).
4. Privacy-by-Design Administrative boundaries granting Administrators zero default read access to user portfolios while enabling time-boxed, user-consented impersonation backed by an immutable audit log (`AC-25`, `AC-26`, `AC-27`).

## Decision
1. **Feature-Sliced Next.js 16 App Router Monolith + Standalone TypeScript Sync Worker**
   - Structure business capabilities as vertical feature modules under `src/features/<feature>/` (`server/`, `components/`, `hooks/`, `__tests__/`) backed by centralized Zod contracts (`src/contracts/*.ts`).
   - Keep `src/app/` routes thin (auth guard + schema validation + feature service delegation).
   - Run scheduled market data and NBP FX sync via an isolated TypeScript worker (`src/worker/`) sharing `src/contracts/` and `src/features/market-data/`, also triggerable via a constant-time `WORKER_SECRET`-guarded `/api/internal/sync` endpoint for container/serverless cron environments.

2. **PostgreSQL 18 + Drizzle ORM with Strict Role Separation & Fail-Closed RLS**
   - Separate database credentials strictly by privilege:
     - `DIRECT_DATABASE_URL` (`app_migrator`, table owner) used exclusively by `drizzle-kit` / migration runner (`SET lock_timeout = '2s'`, `SET statement_timeout = '30s'`).
     - `DATABASE_URL` (`app_runtime`, `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`) used by Next.js runtime with a bounded `pg.Pool` cached on `globalThis` in development.
     - `WORKER_DATABASE_URL` (`app_worker`, `NOSUPERUSER NOBYPASSRLS`) granted `SELECT, INSERT, UPDATE` strictly on `instruments`, `market_prices`, `fx_rates`, and `market_sync_logs`, plus `EXECUTE` on a `SECURITY DEFINER` function `get_active_sync_targets()` returning only deduplicated `(instrument_id, ticker, mic, asset_class, currency)` tuples — zero access to user PII, balances, or transaction rows (`AC-23`).
   - Declare all tenant-owned tables (`broker_accounts`, `transactions`, `import_batches`, `user_instrument_overrides`, `user_tags`, `instrument_tags`, `support_consents`) using `pgTable.withRLS(...)` and `pgPolicy(..., { as: "permissive", for: "all", to: appRuntimeRole, using: ..., withCheck: ... })`, **plus** `ALTER TABLE ... FORCE ROW LEVEL SECURITY;` in SQL migrations.
   -Note on PostgreSQL RLS policy evaluation: using `as: "permissive"` on the primary tenant isolation policy ensures PostgreSQL evaluates `user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid` directly (returning zero rows and rejecting writes with `42501` whenever `app.current_user_id` is unset or belongs to another tenant, unlike a standalone `RESTRICTIVE` policy with no permissive counterpart which denies all access).
   - Wrap every tenant-scoped DB operation in `withTenantTransaction(userId, async (tx) => ...)`, executing `SELECT set_config('app.current_user_id', ${userId}, true)` (transaction-local, safe with `pg.Pool` and PgBouncer transaction pooling) and passing `tx` exclusively into repositories alongside explicit `eq(table.userId, userId)` filters and explicit non-secret column projections.

3. **Better Auth (Self-Hosted) + Invite Gate + Argon2id + TOTP 2FA**
   - Use **Better Auth** (`better-auth` + `drizzleAdapter(db, { provider: "pg" })` + `twoFactor` + `nextCookies()`) persisted in dedicated `auth_users`, `auth_sessions`, `auth_accounts`, `auth_verifications`, and `auth_two_factors` tables (avoiding table-name collision with domain `broker_accounts`), configured with UUID primary keys (`generateId: "uuid"`).
   - Configure Argon2id password hashing (`@node-rs/argon2`) on `emailAndPassword.password`.
   - Enforce `INVITE_ONLY_MODE` inside `databaseHooks.user.create.before` and `POST /api/auth/register` via atomic SQL redemption (`UPDATE invite_codes SET used_by = ..., used_at = NOW() WHERE code_hash = $1 AND used_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())`), preventing bypass via direct `/api/auth/sign-up/email` calls (`AC-2`).
   - Support optional Google OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), TOTP 2FA enrollment/challenge (`twoFactor` plugin), and `HttpOnly`, `Secure` (production), `SameSite=Lax` cookies with database-backed rate limiting on auth routes.
   - Use `src/proxy.ts` (`getSessionCookie()` lightweight check) for optimistic UI redirects and full `auth.api.getSession()` + active `status === 'ACTIVE'` check inside `requirePortfolioPrincipal()` and `requireAdmin()`.

4. **Privacy-by-Design Admin Isolation & Consent-Based Impersonation**
   - `requirePortfolioPrincipal()` refuses requests from `ADMIN` users unless a verified, unexpired, non-revoked support impersonation session is active (`403 ADMIN_CONSENT_REQUIRED`, also logged to `admin_audit_logs`) (`AC-25`).
   - Users explicitly generate/revoke time-limited support consent tokens stored hashed (`SHA-256`) in `support_consents`. Admin impersonation validates the token via a `SECURITY DEFINER` function `verify_support_consent(p_token_hash)` returning only `{ consent_id, user_id, expires_at }`, attaches an `HttpOnly` signed impersonation context cookie bound to the admin's session, renders a persistent impersonation banner, and writes an immutable `admin_audit_logs` record on every viewed/mutated endpoint (`AC-27`).
   - `admin_audit_logs` revokes `UPDATE, DELETE, TRUNCATE` from `app_runtime` and installs an append-only `BEFORE UPDATE OR DELETE` PostgreSQL trigger raising an immutability exception.

## Alternatives Considered
1. **Managed Auth SaaS (Clerk / Auth0)**:
   - *Pros*: Hosted UI and pre-built MFA flows.
   - *Cons*: External vendor lock-in, complicates custom atomic invite-code redemption inside user creation transactions, and fragments user status/impersonation state across external webhooks vs. PostgreSQL RLS. Rejected in favor of self-hosted Better Auth.
2. **Application-Only `WHERE user_id = ?` Filtering Without RLS**:
   - *Pros*: Simpler local setup without PostgreSQL roles.
   - *Cons*: Single missed `.where()` clause leaks cross-tenant portfolio data (`AC-3`). Rejected in favor of defense-in-depth `FORCE ROW LEVEL SECURITY`.
3. **Synchronous Market Scraping in Request Handlers**:
   - *Pros*: No background worker needed.
   - *Cons*: Violates `< 500 ms` p95 dashboard SLA, risks upstream IP bans (`429`), and exposes user portfolio lookups directly to third-party APIs. Rejected in favor of centralized worker sync.

## Consequences
- **Positive**: Cryptographic and database-enforced tenant boundary (`app_runtime` + `FORCE ROW LEVEL SECURITY`), zero external auth SaaS cost, unified TypeScript Zod contracts across client/API/worker, and verifiable audit trails for every admin action.
- **Trade-offs & Risks**: Requires provisioning `app_migrator`, `app_runtime`, and `app_worker` database roles in local/CI/production setups and testing against real PostgreSQL 18 (ephemeral DBs / Testcontainers) rather than mocks. Every new developer slice touching user data must use `withTenantTransaction` exclusively.
- **Compliance / Guardrails**: Automated Vitest integration suites must verify `app_runtime` `NOBYPASSRLS` cross-tenant denial (`42501` / 0 rows), unset context fail-closed behavior, pool non-leakage on `max: 1`, and immutable `admin_audit_logs` enforcement.
