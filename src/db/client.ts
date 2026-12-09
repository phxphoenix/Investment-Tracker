import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { requireEnvVar } from "@/lib/env";
import * as schema from "./schema";

export type AppDatabase = NodePgDatabase<typeof schema>;

const globalForDb = globalThis as unknown as {
  runtimePool?: Pool;
  runtimeDb?: AppDatabase;
  workerPool?: Pool;
  workerDb?: AppDatabase;
};

function createPool(connectionString: string, max: number): Pool {
  return new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function getRuntimePool(): Pool {
  if (globalForDb.runtimePool) {
    return globalForDb.runtimePool;
  }
  const pool = createPool(requireEnvVar("DATABASE_URL"), 10);
  if (process.env.NODE_ENV !== "production") {
    globalForDb.runtimePool = pool;
  }
  return pool;
}

export function getDb(): AppDatabase {
  if (globalForDb.runtimeDb) {
    return globalForDb.runtimeDb;
  }
  const instance = drizzle(getRuntimePool(), { schema });
  if (process.env.NODE_ENV !== "production") {
    globalForDb.runtimeDb = instance;
  }
  return instance;
}

export function getWorkerPool(): Pool {
  if (globalForDb.workerPool) {
    return globalForDb.workerPool;
  }
  const pool = createPool(requireEnvVar("WORKER_DATABASE_URL"), 5);
  if (process.env.NODE_ENV !== "production") {
    globalForDb.workerPool = pool;
  }
  return pool;
}

export function getWorkerDb(): AppDatabase {
  if (globalForDb.workerDb) {
    return globalForDb.workerDb;
  }
  const instance = drizzle(getWorkerPool(), { schema });
  if (process.env.NODE_ENV !== "production") {
    globalForDb.workerDb = instance;
  }
  return instance;
}

export function createMigratorClient(): { pool: Pool; db: AppDatabase } {
  const pool = createPool(requireEnvVar("DIRECT_DATABASE_URL"), 2);
  return {
    pool,
    db: drizzle(pool, { schema }),
  };
}
