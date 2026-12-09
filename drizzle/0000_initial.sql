CREATE TYPE "public"."asset_class" AS ENUM('ETF', 'Stocks', 'Cryptocurrencies', 'Bonds', 'Commodities', 'Cash');--> statement-breakpoint
CREATE TYPE "public"."broker_preset" AS ENUM('CUSTOM', 'UNIVERSAL_CSV', 'XTB', 'MBANK');--> statement-breakpoint
CREATE TYPE "public"."fx_rate_source" AS ENUM('NBP_TABLE_A', 'MANUAL');--> statement-breakpoint
CREATE TYPE "public"."fx_source" AS ENUM('NBP_TABLE_A', 'NBP_CARRY_FORWARD', 'MANUAL', 'IDENTITY_PLN');--> statement-breakpoint
CREATE TYPE "public"."market_price_status" AS ENUM('FRESH', 'ERROR');--> statement-breakpoint
CREATE TYPE "public"."market_sync_status" AS ENUM('SUCCESS', 'PARTIAL', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."plan_tier" AS ENUM('FREE', 'PRO');--> statement-breakpoint
CREATE TYPE "public"."transaction_type" AS ENUM('BUY', 'SELL', 'DIVIDEND', 'WHT', 'FEE', 'SPLIT');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('USER', 'ADMIN');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('ACTIVE', 'SUSPENDED', 'PENDING_APPROVAL');--> statement-breakpoint
CREATE TABLE "admin_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_id" uuid NOT NULL,
	"target_user_id" uuid,
	"consent_id" uuid,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "auth_two_factors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"name" text NOT NULL,
	"image" text,
	"role" "user_role" DEFAULT 'USER' NOT NULL,
	"status" "user_status" DEFAULT 'ACTIVE' NOT NULL,
	"plan_tier" "plan_tier" DEFAULT 'FREE' NOT NULL,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "auth_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "broker_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"broker_preset" "broker_preset" DEFAULT 'CUSTOM' NOT NULL,
	"currency" char(3) DEFAULT 'PLN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "broker_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "corporate_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"instrument_id" uuid NOT NULL,
	"action_type" text NOT NULL,
	"effective_date" date NOT NULL,
	"split_ratio" numeric(18, 8) NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_corporate_actions_split_pos" CHECK ("corporate_actions"."split_ratio" > 0)
);
--> statement-breakpoint
CREATE TABLE "fx_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"currency_pair" text NOT NULL,
	"rate_date" date NOT NULL,
	"rate" numeric(18, 8) NOT NULL,
	"source" "fx_rate_source" DEFAULT 'NBP_TABLE_A' NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_fx_rates_rate_pos" CHECK ("fx_rates"."rate" > 0)
);
--> statement-breakpoint
CREATE TABLE "import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"preset" text NOT NULL,
	"filename" text NOT NULL,
	"total_rows" integer NOT NULL,
	"inserted_rows" integer NOT NULL,
	"duplicate_rows" integer NOT NULL,
	"error_rows" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "import_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "instrument_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"instrument_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "instrument_tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "instruments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"isin" text,
	"ticker" text NOT NULL,
	"mic" text NOT NULL,
	"name" text NOT NULL,
	"asset_class" "asset_class" NOT NULL,
	"listing_country" text NOT NULL,
	"exposure_region" text NOT NULL,
	"currency" char(3) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invite_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL,
	"code_prefix" text NOT NULL,
	"created_by" uuid NOT NULL,
	"used_by" uuid,
	"expires_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invite_codes_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "market_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"instrument_id" uuid NOT NULL,
	"price" numeric(20, 8) NOT NULL,
	"currency" char(3) NOT NULL,
	"provider" text NOT NULL,
	"status" "market_price_status" DEFAULT 'FRESH' NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	CONSTRAINT "market_prices_instrument_id_unique" UNIQUE("instrument_id")
);
--> statement-breakpoint
CREATE TABLE "market_sync_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"status" "market_sync_status" NOT NULL,
	"tickers_attempted" integer NOT NULL,
	"tickers_succeeded" integer NOT NULL,
	"tickers_failed" integer NOT NULL,
	"error_summary" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "support_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_consents_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "support_consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"instrument_id" uuid NOT NULL,
	"type" "transaction_type" NOT NULL,
	"executed_at" timestamp with time zone NOT NULL,
	"quantity" numeric(20, 8) NOT NULL,
	"unit_price" numeric(20, 8) NOT NULL,
	"currency" char(3) NOT NULL,
	"fx_rate_to_pln" numeric(18, 8) NOT NULL,
	"fx_source" "fx_source" NOT NULL,
	"fee" numeric(20, 8) DEFAULT '0' NOT NULL,
	"split_ratio" numeric(18, 8),
	"dedup_hash" text NOT NULL,
	"import_batch_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_transactions_qty_nonneg" CHECK ("transactions"."quantity" >= 0),
	CONSTRAINT "chk_transactions_price_nonneg" CHECK ("transactions"."unit_price" >= 0),
	CONSTRAINT "chk_transactions_fee_nonneg" CHECK ("transactions"."fee" >= 0),
	CONSTRAINT "chk_transactions_fx_pos" CHECK ("transactions"."fx_rate_to_pln" > 0),
	CONSTRAINT "chk_transactions_split_pos" CHECK ("transactions"."split_ratio" IS NULL OR "transactions"."split_ratio" > 0)
);
--> statement-breakpoint
ALTER TABLE "transactions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "user_instrument_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"instrument_id" uuid NOT NULL,
	"asset_class_override" "asset_class",
	"exposure_region_override" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_instrument_overrides" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "user_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_user_tags_len" CHECK (char_length("user_tags"."name") BETWEEN 1 AND 50)
);
--> statement-breakpoint
ALTER TABLE "user_tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_admin_id_auth_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."auth_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_target_user_id_auth_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."auth_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_accounts" ADD CONSTRAINT "auth_accounts_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_two_factors" ADD CONSTRAINT "auth_two_factors_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broker_accounts" ADD CONSTRAINT "broker_accounts_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "corporate_actions" ADD CONSTRAINT "corporate_actions_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "corporate_actions" ADD CONSTRAINT "corporate_actions_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instrument_tags" ADD CONSTRAINT "instrument_tags_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instrument_tags" ADD CONSTRAINT "instrument_tags_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instrument_tags" ADD CONSTRAINT "instrument_tags_tag_id_user_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."user_tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_codes" ADD CONSTRAINT "invite_codes_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_codes" ADD CONSTRAINT "invite_codes_used_by_auth_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."auth_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_prices" ADD CONSTRAINT "market_prices_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_consents" ADD CONSTRAINT "support_consents_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_id_broker_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."broker_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_instrument_overrides" ADD CONSTRAINT "user_instrument_overrides_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_instrument_overrides" ADD CONSTRAINT "user_instrument_overrides_instrument_id_instruments_id_fk" FOREIGN KEY ("instrument_id") REFERENCES "public"."instruments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_tags" ADD CONSTRAINT "user_tags_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_admin_audit_logs_admin_created" ON "admin_audit_logs" USING btree ("admin_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_admin_audit_logs_target_created" ON "admin_audit_logs" USING btree ("target_user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_auth_accounts_user_id" ON "auth_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_auth_sessions_user_id" ON "auth_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_auth_two_factors_user_id" ON "auth_two_factors" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_broker_accounts_user_norm_name" ON "broker_accounts" USING btree ("user_id","normalized_name");--> statement-breakpoint
CREATE INDEX "idx_corporate_actions_inst_date" ON "corporate_actions" USING btree ("instrument_id","effective_date");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_fx_rates_pair_date" ON "fx_rates" USING btree ("currency_pair","rate_date");--> statement-breakpoint
CREATE INDEX "idx_import_batches_user_created" ON "import_batches" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_instrument_tags_user_inst_tag" ON "instrument_tags" USING btree ("user_id","instrument_id","tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_instruments_ticker_mic" ON "instruments" USING btree ("ticker","mic");--> statement-breakpoint
CREATE INDEX "idx_instruments_isin" ON "instruments" USING btree ("isin");--> statement-breakpoint
CREATE INDEX "idx_instruments_asset_class" ON "instruments" USING btree ("asset_class");--> statement-breakpoint
CREATE INDEX "idx_market_sync_logs_started" ON "market_sync_logs" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "idx_support_consents_user_created" ON "support_consents" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_transactions_user_dedup" ON "transactions" USING btree ("user_id","dedup_hash");--> statement-breakpoint
CREATE INDEX "idx_transactions_user_executed" ON "transactions" USING btree ("user_id","executed_at");--> statement-breakpoint
CREATE INDEX "idx_transactions_user_acct_inst_exec" ON "transactions" USING btree ("user_id","account_id","instrument_id","executed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_user_inst_override" ON "user_instrument_overrides" USING btree ("user_id","instrument_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_user_tags_user_norm_name" ON "user_tags" USING btree ("user_id","normalized_name");--> statement-breakpoint
CREATE POLICY "broker_accounts_tenant_isolation" ON "broker_accounts" AS PERMISSIVE FOR ALL TO "app_runtime" USING ("broker_accounts"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid) WITH CHECK ("broker_accounts"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "import_batches_tenant_isolation" ON "import_batches" AS PERMISSIVE FOR ALL TO "app_runtime" USING ("import_batches"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid) WITH CHECK ("import_batches"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "instrument_tags_tenant_isolation" ON "instrument_tags" AS PERMISSIVE FOR ALL TO "app_runtime" USING ("instrument_tags"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid) WITH CHECK ("instrument_tags"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "support_consents_tenant_isolation" ON "support_consents" AS PERMISSIVE FOR ALL TO "app_runtime" USING ("support_consents"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid) WITH CHECK ("support_consents"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "transactions_tenant_isolation" ON "transactions" AS PERMISSIVE FOR ALL TO "app_runtime" USING ("transactions"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid) WITH CHECK ("transactions"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "user_instrument_overrides_tenant_isolation" ON "user_instrument_overrides" AS PERMISSIVE FOR ALL TO "app_runtime" USING ("user_instrument_overrides"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid) WITH CHECK ("user_instrument_overrides"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "user_tags_tenant_isolation" ON "user_tags" AS PERMISSIVE FOR ALL TO "app_runtime" USING ("user_tags"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid) WITH CHECK ("user_tags"."user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid);