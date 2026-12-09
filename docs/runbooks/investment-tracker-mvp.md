# Operational Runbook: `investment-tracker-mvp`

- **Release / PR**: `v0.1.0` (`feat/investment-tracker-mvp`)
- **Owner / On-Call**: Vestra Ledger Engineering / Platform Owner
- **Risk Tier**: `high` (PostgreSQL 18 RLS multi-tenancy, Argon2id/TOTP Auth, Fixed-Point WAC Accounting, File Upload Ingestion, Admin Impersonation)
- **Affected Services / Datastores**: Next.js 16 Web App (`vestra-ledger`), Sync Worker (`worker:sync-once` / `/api/internal/sync`), PostgreSQL 18 (`app_migrator`, `app_runtime`, `app_worker`), External APIs (Yahoo Finance, CoinGecko, NBP Table A, optional Google OAuth)

---

## 1. Environment, Database Roles & Migration Readiness

### Required Environment Variables (`.env.example`)
Provision all required secrets in `.env.local` (dev) or deployment secret manager before booting the application or running migrations (never commit `.env*` secret files; only `.env.example` is tracked):

| Variable | Role / Purpose | Notes |
| :--- | :--- | :--- |
| `DATABASE_URL` | `app_runtime` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`) | Used by Next.js server routes & `withTenantTransaction` |
| `DIRECT_DATABASE_URL` | `app_migrator` (table owner) | Used **exclusively** by `db:migrate` and `db:seed` |
| `WORKER_DATABASE_URL` | `app_worker` (least-privilege shared cache writer) | Granted `SELECT, INSERT, UPDATE` only on `instruments`, `market_prices`, `fx_rates`, `market_sync_logs` + `EXECUTE` on `get_active_sync_targets()` |
| `BETTER_AUTH_SECRET` | Session & cookie signing secret | Minimum 16+ chars (recommend 32+ random bytes) |
| `BETTER_AUTH_URL` | Canonical Better Auth base URL | e.g. `https://ledger.example.com` |
| `NEXT_PUBLIC_APP_URL` | Public browser origin URL | Sole `NEXT_PUBLIC_*` variable |
| `WORKER_SECRET` | Shared bearer/header secret for `POST /api/internal/sync` | Minimum 16+ chars; verified via SHA-256 `timingSafeEqual` |
| `STALE_QUOTE_MINUTES` | Freshness threshold for market prices | Default: `90` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Optional Google OAuth 2.0 credentials | Required only when `FF_GOOGLE_OAUTH="true"` |
| `LOG_LEVEL` / `NODE_ENV` | Runtime logging & mode | `info` / `production` |

### Database Migration & Seed Execution
Run migrations and global instrument dictionary seeding using `DIRECT_DATABASE_URL` (`app_migrator`, which enforces `SET lock_timeout = '2s'` and `SET statement_timeout = '30s'` in `src/db/migrate.ts`):

```powershell
# 1. Apply Drizzle SQL migrations (0000_initial.sql, 0001_rls_and_roles.sql)
npm.cmd run db:migrate

# 2. Seed Global Instrument Dictionary (idempotent upsert)
npm.cmd run db:seed

# 3. Optional: execute initial market price & NBP Table A FX sync
npm.cmd run worker:sync-once
```

---

## 2. Key Signals, Telemetry, SLOs & Alerts

- **Structured Logs (`src/lib/logger.ts`)**:
  - `pino` JSON logs tagged with `service: "vestra-ledger"` and `correlationId` (`X-Request-Id` propagated by `src/proxy.ts` and API handlers).
  - Strict `redact.paths` (`[REDACTED]`) masks both top-level and nested `password`, `passwordHash`, `token`, `tokenHash`, `secret`, `totpSecret`, `consentToken`, `authorization`, `cookie`, `email`, `balance`, `quantity`, `unitPrice`, `marketValuePln`, and `costBasisPln`.
  - Confirm zero raw secrets, emails, consent tokens, or monetary amounts appear in log streams.
- **OpenTelemetry Traces & Metrics (`src/lib/telemetry.ts`)**:
  - **Traces (`vestra-ledger` v0.1.0)**: `http.request` (`/api/portfolio/summary`, `/api/transactions`, `/api/import/commit`, `/api/internal/sync`), `db.with_tenant_transaction`, `ledger.wac_replay`, `import.dry_run`, `import.commit`, `worker.market_sync`, `worker.nbp_fx_sync`, `api.internal.sync`.
  - **Metrics**:
    - `http_request_duration_ms` (histogram, ms) — **SLO**: `p95 < 500ms` on `/api/portfolio/summary` and `/api/transactions`; 5xx error rate `< 1%`.
    - `market_sync_tickers_succeeded` / `market_sync_tickers_failed` (counters) — Alert if `market_sync_tickers_failed > 0` across 2 consecutive runs.
    - `market_stale_instruments_count` (up/down counter) — Alert if `staleCount > 0` for longer than `STALE_QUOTE_MINUTES` (default `90m`).
    - `admin_access_denied_total` (counter) — Page/investigate unexpected spikes in `ADMIN_PORTFOLIO_ACCESS_DENIED` events in `admin_audit_logs`.
- **Health & Readiness Endpoint**:
  - `GET /api/health` runs `SELECT 1` with a `2s` timeout and returns `lastSyncAt` + `staleCount` (`200 {"ok":true,"db":"up",...}` when healthy; `503 {"ok":false,"db":"down",...}` when degraded).

---

## 3. Feature-Flag Kill-Switches & Progressive Rollout Steps

All runtime flags are controlled via environment variables in `src/lib/feature-flags.ts` (`.env.example`):

| Flag Env Var | Default | Purpose / Kill-Switch Behavior |
| :--- | :--- | :--- |
| `FF_INVITE_ONLY_MODE` | `true` | Enforces single-use invite code gate on `POST /api/auth/register`. Keep `true` for controlled cohort onboarding. |
| `FF_GOOGLE_OAUTH` | `false` | Enables Google OAuth sign-in UI and provider registration. Keep `false` in Stage 1 canary while invite-only onboarding is active (`[OBS-4]`). |
| `FF_BROKER_XLSX_IMPORT` | `true` | Enables broker `.xlsx` / `.csv` preset imports (including **XTB** `.xlsx`/`.csv` and **mBank** `.csv` parsing in `csv-import-export`). Set to `false` to immediately block `.xlsx`/broker preset ingestion if a parser/upload incident occurs. |
| `FF_ADMIN_IMPERSONATION` | `true` | Enables consent-token-based admin impersonation (`/api/admin/impersonation/start`). Set to `false` to instantly disable all impersonation sessions. |
| `FF_BACKGROUND_SYNC_ENABLED` | `true` | Kill-switch for scheduled background worker & `POST /api/internal/sync`. Setting to `false` causes `runMarketSync()` to return `{ skipped: true, targetsCount: 0 }` immediately (while preserving explicit Admin manual sync triggers via `{ force: true }`). |

### Progressive Rollout Sequence
1. **Stage 0 (Pre-Deploy Defaults)**: Deploy with `FF_INVITE_ONLY_MODE="true"`, `FF_GOOGLE_OAUTH="false"`, `FF_BACKGROUND_SYNC_ENABLED="true"`, `FF_BROKER_XLSX_IMPORT="true"`, `FF_ADMIN_IMPERSONATION="true"`.
2. **Stage 1 (Canary — Internal Cohort / Single Invite Batch)**: Issue 1–5 admin invite codes (`POST /api/admin/invites`). Run `worker:sync-once` and monitor `GET /api/health`, `pino` logs, and `http_request_duration_ms` for 15 minutes.
3. **Stage 2 (Ramp — Early Investors)**: Expand invite codes; verify XTB/mBank import dry-run/commit (`import.commit`) and NBP carry-forward FX resolution.
4. **Stage 3 (Full Rollout)**: Open broader invite distribution (or set `FF_INVITE_ONLY_MODE="false"` / `FF_GOOGLE_OAUTH="true"` only after configuring `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` and validating OAuth onboarding policy).
5. **Abort Criteria**: Halt rollout and trigger kill-switch / rollback immediately if `/api/health` returns `503`, 5xx rate exceeds `1%`, `p95` exceeds `500ms` sustained for `5m`, or any `42501`/cross-tenant RLS anomaly appears.

---

## 4. Post-Deploy Smoke Checks

Execute immediately after deployment (replace `<service-host>` with the target origin, e.g. `http://localhost:3000` or `https://ledger.example.com`):

```bash
# 1. Database & sync readiness check (expect HTTP 200 {"ok":true,"db":"up",...} when DB is provisioned)
curl -fsS -H "X-Request-Id: smoke-health-010" "https://<service-host>/api/health"

# 2. Public login surface & security headers check (expect HTTP 200 + CSP/HSTS headers)
curl -fsSI "https://<service-host>/login"

# 3. Protected portfolio boundary check (unauthenticated request MUST return HTTP 401 application/problem+json)
curl -sS -i -H "X-Request-Id: smoke-auth-010" "https://<service-host>/api/portfolio/summary"
```

- **Expected Results**:
  - `GET /api/health`: HTTP `200` with `{"ok":true,"db":"up","lastSyncAt":...,"staleCount":...}` and `X-Request-Id: smoke-health-010`.
  - `GET /login`: HTTP `200` with `Content-Security-Policy` and `Strict-Transport-Security` headers present.
  - `GET /api/portfolio/summary` (unauthenticated): HTTP `401` (`Content-Type: application/problem+json`, `"code":"UNAUTHORIZED"`), confirming zero unauthenticated data exposure.
  - Authenticated verification (with provisioned user session cookie): `GET /api/portfolio/summary` returns HTTP `200` in `< 500ms`; Admin account without consent token receives HTTP `403` (`"code":"ADMIN_CONSENT_REQUIRED"`).

---

## 5. Deterministic Rollback Command & Verification

1. **Immediate Mitigation (Zero-Downtime Kill-Switches)**:
   Set the affected `FF_*` environment variable to `"false"` and restart/reload the app or worker process:
   ```powershell
   # Halt automated background market/FX sync
   $env:FF_BACKGROUND_SYNC_ENABLED = "false"

   # Disable XTB/mBank XLSX/broker import ingestion
   $env:FF_BROKER_XLSX_IMPORT = "false"

   # Disable consent-based admin impersonation
   $env:FF_ADMIN_IMPERSONATION = "false"
   ```
2. **Code / Deployment Rollback**:
   ```bash
   # Revert the merge commit on the release branch or redeploy the prior known-good image/tag
   git revert -m 1 <merge-commit-sha>
   # Build and restart the previous known-good release artifact
   npm.cmd ci && npm.cmd run build && npm.cmd run start
   ```
3. **Data / Migration Compatibility Note**:
   - `0000_initial.sql` and `0001_rls_and_roles.sql` establish the initial `v0.1.0` schema (`app_migrator`, `app_runtime`, `app_worker`, `FORCE ROW LEVEL SECURITY` on 7 tenant tables, and immutable `admin_audit_logs` trigger).
   - Never drop tables or disable `FORCE ROW LEVEL SECURITY` during an incident rollback; if rolling back a forward application bug within `v0.1.x`, keep the PostgreSQL schema intact and roll back only the application container/deployment.
4. **Post-Rollback Verification**:
   - Re-run all 3 commands in Section 4 (Post-Deploy Smoke Checks).
   - Confirm `GET /api/health` returns `200 {"ok":true,"db":"up",...}`, `GET /api/portfolio/summary` rejects unauthenticated calls with `401`, and `market_sync_tickers_failed` / error-rate alerts return to baseline.
