SET lock_timeout = '2s';--> statement-breakpoint
SET statement_timeout = '30s';--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_worker') THEN
    CREATE ROLE app_worker NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint

-- Enforce RLS even for table owners on all 7 tenant-owned tables
ALTER TABLE "broker_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "import_batches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "transactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_instrument_overrides" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_tags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "instrument_tags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_consents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- Least-privilege grants for app_runtime
GRANT USAGE ON SCHEMA public TO app_runtime;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "auth_users",
  "auth_sessions",
  "auth_accounts",
  "auth_verifications",
  "auth_two_factors",
  "invite_codes",
  "instruments",
  "corporate_actions",
  "market_prices",
  "fx_rates",
  "market_sync_logs",
  "broker_accounts",
  "import_batches",
  "transactions",
  "user_instrument_overrides",
  "user_tags",
  "instrument_tags",
  "support_consents"
TO app_runtime;--> statement-breakpoint

GRANT SELECT, INSERT ON "admin_audit_logs" TO app_runtime;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "admin_audit_logs" FROM app_runtime;--> statement-breakpoint

-- Least-privilege grants for app_worker (zero access to tenant tables or auth PII)
GRANT USAGE ON SCHEMA public TO app_worker;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON
  "instruments",
  "market_prices",
  "fx_rates",
  "market_sync_logs"
TO app_worker;--> statement-breakpoint

-- Immutable append-only trigger on admin_audit_logs
CREATE OR REPLACE FUNCTION prevent_admin_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs is append-only; UPDATE and DELETE are prohibited'
    USING ERRCODE = '42501';
END;
$$;--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON "admin_audit_logs";--> statement-breakpoint
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON "admin_audit_logs"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_admin_audit_log_mutation();--> statement-breakpoint

-- SECURITY DEFINER deduplicated active sync targets for app_worker (zero PII)
CREATE OR REPLACE FUNCTION get_active_sync_targets()
RETURNS TABLE (
  instrument_id uuid,
  ticker text,
  mic text,
  asset_class asset_class,
  currency char(3)
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT
    i.id AS instrument_id,
    i.ticker,
    i.mic,
    i.asset_class,
    i.currency
  FROM public.instruments i
  INNER JOIN public.transactions t ON t.instrument_id = i.id
  WHERE i.is_active = true;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION get_active_sync_targets() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION get_active_sync_targets() TO app_worker, app_runtime;--> statement-breakpoint

-- SECURITY DEFINER consent token verification for admin impersonation start
CREATE OR REPLACE FUNCTION verify_support_consent(p_token_hash text)
RETURNS TABLE (
  consent_id uuid,
  user_id uuid,
  expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    sc.id AS consent_id,
    sc.user_id,
    sc.expires_at
  FROM public.support_consents sc
  WHERE sc.token_hash = p_token_hash
    AND sc.revoked_at IS NULL
    AND sc.expires_at > NOW()
  LIMIT 1;
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION verify_support_consent(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION verify_support_consent(text) TO app_runtime;
