import "dotenv/config";
import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createMigratorClient } from "./client";

export async function runMigrations(): Promise<void> {
  const { pool, db } = createMigratorClient();
  try {
    await db.execute(sql`SET lock_timeout = '2s'`);
    await db.execute(sql`SET statement_timeout = '30s'`);
    await migrate(db, {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });
  } finally {
    await pool.end();
  }
}

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join("src", "db", "migrate.ts"));

if (isDirectExecution) {
  runMigrations()
    .then(() => {
      console.log("Database migrations applied successfully.");
    })
    .catch((err) => {
      console.error("Database migration failed:", err);
      process.exit(1);
    });
}
