import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appRuntimeRole } from "./roles";

// ============================================================================
// PostgreSQL Enums
// ============================================================================

export const userRoleEnum = pgEnum("user_role", ["USER", "ADMIN"]);
export const userStatusEnum = pgEnum("user_status", [
  "ACTIVE",
  "SUSPENDED",
  "PENDING_APPROVAL",
]);
export const planTierEnum = pgEnum("plan_tier", ["FREE", "PRO"]);
export const brokerPresetEnum = pgEnum("broker_preset", [
  "CUSTOM",
  "UNIVERSAL_CSV",
  "XTB",
  "MBANK",
]);
export const transactionTypeEnum = pgEnum("transaction_type", [
  "BUY",
  "SELL",
  "DIVIDEND",
  "WHT",
  "FEE",
  "SPLIT",
]);
export const fxSourceEnum = pgEnum("fx_source", [
  "NBP_TABLE_A",
  "NBP_CARRY_FORWARD",
  "MANUAL",
  "IDENTITY_PLN",
]);
export const assetClassEnum = pgEnum("asset_class", [
  "ETF",
  "Stocks",
  "Cryptocurrencies",
  "Bonds",
  "Commodities",
  "Cash",
]);
export const marketPriceStatusEnum = pgEnum("market_price_status", [
  "FRESH",
  "ERROR",
]);
export const fxRateSourceEnum = pgEnum("fx_rate_source", [
  "NBP_TABLE_A",
  "MANUAL",
]);
export const marketSyncStatusEnum = pgEnum("market_sync_status", [
  "SUCCESS",
  "PARTIAL",
  "FAILED",
]);

const tenantRlsExpression = (userIdCol: unknown) =>
  sql`${userIdCol} = NULLIF(current_setting('app.current_user_id', true), '')::uuid`;

// ============================================================================
// Better Auth & Access Governance Tables
// ============================================================================

export const authUsers = pgTable("auth_users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  name: text("name").notNull(),
  image: text("image"),
  role: userRoleEnum("role").default("USER").notNull(),
  status: userStatusEnum("status").default("ACTIVE").notNull(),
  planTier: planTierEnum("plan_tier").default("FREE").notNull(),
  twoFactorEnabled: boolean("two_factor_enabled").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
});

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("idx_auth_sessions_user_id").on(t.userId)],
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
      mode: "date",
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
      mode: "date",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [index("idx_auth_accounts_user_id").on(t.userId)],
);

export const authVerifications = pgTable("auth_verifications", {
  id: uuid("id").defaultRandom().primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
});

export const authTwoFactors = pgTable(
  "auth_two_factors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
  },
  (t) => [index("idx_auth_two_factors_user_id").on(t.userId)],
);

export const inviteCodes = pgTable("invite_codes", {
  id: uuid("id").defaultRandom().primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  codePrefix: text("code_prefix").notNull(),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => authUsers.id, { onDelete: "restrict" }),
  usedBy: uuid("used_by").references(() => authUsers.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
  usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
});

// ============================================================================
// Shared Reference, Market Cache & Append-Only Audit Tables
// ============================================================================

export const instruments = pgTable(
  "instruments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    isin: text("isin"),
    ticker: text("ticker").notNull(),
    mic: text("mic").notNull(),
    name: text("name").notNull(),
    assetClass: assetClassEnum("asset_class").notNull(),
    listingCountry: text("listing_country").notNull(),
    exposureRegion: text("exposure_region").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("uq_instruments_ticker_mic").on(t.ticker, t.mic),
    index("idx_instruments_isin").on(t.isin),
    index("idx_instruments_asset_class").on(t.assetClass),
  ],
);

export const corporateActions = pgTable(
  "corporate_actions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    instrumentId: uuid("instrument_id")
      .notNull()
      .references(() => instruments.id, { onDelete: "cascade" }),
    actionType: text("action_type").notNull(),
    effectiveDate: date("effective_date", { mode: "string" }).notNull(),
    splitRatio: numeric("split_ratio", { precision: 18, scale: 8 }).notNull(),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => authUsers.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("idx_corporate_actions_inst_date").on(t.instrumentId, t.effectiveDate),
    check("chk_corporate_actions_split_pos", sql`${t.splitRatio} > 0`),
  ],
);

export const marketPrices = pgTable("market_prices", {
  id: uuid("id").defaultRandom().primaryKey(),
  instrumentId: uuid("instrument_id")
    .notNull()
    .unique()
    .references(() => instruments.id, { onDelete: "cascade" }),
  price: numeric("price", { precision: 20, scale: 8 }).notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  provider: text("provider").notNull(),
  status: marketPriceStatusEnum("status").default("FRESH").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull(),
  lastError: text("last_error"),
});

export const fxRates = pgTable(
  "fx_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    currencyPair: text("currency_pair").notNull(),
    rateDate: date("rate_date", { mode: "string" }).notNull(),
    rate: numeric("rate", { precision: 18, scale: 8 }).notNull(),
    source: fxRateSourceEnum("source").default("NBP_TABLE_A").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("uq_fx_rates_pair_date").on(t.currencyPair, t.rateDate),
    check("chk_fx_rates_rate_pos", sql`${t.rate} > 0`),
  ],
);

export const marketSyncLogs = pgTable(
  "market_sync_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: text("provider").notNull(),
    status: marketSyncStatusEnum("status").notNull(),
    tickersAttempted: integer("tickers_attempted").notNull(),
    tickersSucceeded: integer("tickers_succeeded").notNull(),
    tickersFailed: integer("tickers_failed").notNull(),
    errorSummary: text("error_summary"),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),
  },
  (t) => [index("idx_market_sync_logs_started").on(t.startedAt)],
);

export const adminAuditLogs = pgTable(
  "admin_audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "restrict" }),
    targetUserId: uuid("target_user_id").references(() => authUsers.id, {
      onDelete: "set null",
    }),
    consentId: uuid("consent_id"),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    metadataJson: jsonb("metadata_json")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    ipHash: text("ip_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("idx_admin_audit_logs_admin_created").on(t.adminId, t.createdAt),
    index("idx_admin_audit_logs_target_created").on(t.targetUserId, t.createdAt),
  ],
);

// ============================================================================
// Tenant-Scoped Tables (PostgreSQL RLS + FORCE ROW LEVEL SECURITY)
// ============================================================================

export const brokerAccounts = pgTable(
  "broker_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    brokerPreset: brokerPresetEnum("broker_preset").default("CUSTOM").notNull(),
    currency: char("currency", { length: 3 }).default("PLN").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("uq_broker_accounts_user_norm_name").on(t.userId, t.normalizedName),
    pgPolicy("broker_accounts_tenant_isolation", {
      as: "permissive",
      for: "all",
      to: appRuntimeRole,
      using: tenantRlsExpression(t.userId),
      withCheck: tenantRlsExpression(t.userId),
    }),
  ],
).enableRLS();

export const importBatches = pgTable(
  "import_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    preset: text("preset").notNull(),
    filename: text("filename").notNull(),
    totalRows: integer("total_rows").notNull(),
    insertedRows: integer("inserted_rows").notNull(),
    duplicateRows: integer("duplicate_rows").notNull(),
    errorRows: integer("error_rows").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("idx_import_batches_user_created").on(t.userId, t.createdAt),
    pgPolicy("import_batches_tenant_isolation", {
      as: "permissive",
      for: "all",
      to: appRuntimeRole,
      using: tenantRlsExpression(t.userId),
      withCheck: tenantRlsExpression(t.userId),
    }),
  ],
).enableRLS();

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => brokerAccounts.id, { onDelete: "restrict" }),
    instrumentId: uuid("instrument_id")
      .notNull()
      .references(() => instruments.id, { onDelete: "restrict" }),
    type: transactionTypeEnum("type").notNull(),
    executedAt: timestamp("executed_at", { withTimezone: true, mode: "date" }).notNull(),
    quantity: numeric("quantity", { precision: 20, scale: 8 }).notNull(),
    unitPrice: numeric("unit_price", { precision: 20, scale: 8 }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    fxRateToPln: numeric("fx_rate_to_pln", { precision: 18, scale: 8 }).notNull(),
    fxSource: fxSourceEnum("fx_source").notNull(),
    fee: numeric("fee", { precision: 20, scale: 8 }).default("0").notNull(),
    splitRatio: numeric("split_ratio", { precision: 18, scale: 8 }),
    dedupHash: text("dedup_hash").notNull(),
    importBatchId: uuid("import_batch_id").references(() => importBatches.id, {
      onDelete: "set null",
    }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("uq_transactions_user_dedup").on(t.userId, t.dedupHash),
    index("idx_transactions_user_executed").on(t.userId, t.executedAt),
    index("idx_transactions_user_acct_inst_exec").on(
      t.userId,
      t.accountId,
      t.instrumentId,
      t.executedAt,
    ),
    check("chk_transactions_qty_nonneg", sql`${t.quantity} >= 0`),
    check("chk_transactions_price_nonneg", sql`${t.unitPrice} >= 0`),
    check("chk_transactions_fee_nonneg", sql`${t.fee} >= 0`),
    check("chk_transactions_fx_pos", sql`${t.fxRateToPln} > 0`),
    check(
      "chk_transactions_split_pos",
      sql`${t.splitRatio} IS NULL OR ${t.splitRatio} > 0`,
    ),
    pgPolicy("transactions_tenant_isolation", {
      as: "permissive",
      for: "all",
      to: appRuntimeRole,
      using: tenantRlsExpression(t.userId),
      withCheck: tenantRlsExpression(t.userId),
    }),
  ],
).enableRLS();

export const userInstrumentOverrides = pgTable(
  "user_instrument_overrides",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    instrumentId: uuid("instrument_id")
      .notNull()
      .references(() => instruments.id, { onDelete: "cascade" }),
    assetClassOverride: assetClassEnum("asset_class_override"),
    exposureRegionOverride: text("exposure_region_override"),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("uq_user_inst_override").on(t.userId, t.instrumentId),
    pgPolicy("user_instrument_overrides_tenant_isolation", {
      as: "permissive",
      for: "all",
      to: appRuntimeRole,
      using: tenantRlsExpression(t.userId),
      withCheck: tenantRlsExpression(t.userId),
    }),
  ],
).enableRLS();

export const userTags = pgTable(
  "user_tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("uq_user_tags_user_norm_name").on(t.userId, t.normalizedName),
    check("chk_user_tags_len", sql`char_length(${t.name}) BETWEEN 1 AND 50`),
    pgPolicy("user_tags_tenant_isolation", {
      as: "permissive",
      for: "all",
      to: appRuntimeRole,
      using: tenantRlsExpression(t.userId),
      withCheck: tenantRlsExpression(t.userId),
    }),
  ],
).enableRLS();

export const instrumentTags = pgTable(
  "instrument_tags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    instrumentId: uuid("instrument_id")
      .notNull()
      .references(() => instruments.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => userTags.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("uq_instrument_tags_user_inst_tag").on(
      t.userId,
      t.instrumentId,
      t.tagId,
    ),
    pgPolicy("instrument_tags_tenant_isolation", {
      as: "permissive",
      for: "all",
      to: appRuntimeRole,
      using: tenantRlsExpression(t.userId),
      withCheck: tenantRlsExpression(t.userId),
    }),
  ],
).enableRLS();

export const supportConsents = pgTable(
  "support_consents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("idx_support_consents_user_created").on(t.userId, t.createdAt),
    pgPolicy("support_consents_tenant_isolation", {
      as: "permissive",
      for: "all",
      to: appRuntimeRole,
      using: tenantRlsExpression(t.userId),
      withCheck: tenantRlsExpression(t.userId),
    }),
  ],
).enableRLS();
