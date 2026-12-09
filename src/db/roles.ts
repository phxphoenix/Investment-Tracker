import { pgRole } from "drizzle-orm/pg-core";

/**
 * Least-privilege runtime role (NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS).
 * Created and granted privileges by drizzle/0001_rls_and_roles.sql.
 */
export const appRuntimeRole = pgRole("app_runtime").existing();

/**
 * Least-privilege background sync worker role (zero access to tenant tables or auth PII).
 */
export const appWorkerRole = pgRole("app_worker").existing();
