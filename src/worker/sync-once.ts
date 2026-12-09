import "dotenv/config";
import path from "node:path";
import { getWorkerPool } from "@/db";
import { logger } from "@/lib/logger";
import { runMarketSync } from "./sync-runner";

export async function runOnceCli(): Promise<void> {
  const controller = new AbortController();
  const onSignal = () => {
    logger.warn("Received shutdown signal during worker sync; aborting gracefully");
    controller.abort();
  };

  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const result = await runMarketSync({ signal: controller.signal });
    logger.info(
      {
        skipped: result.skipped,
        targetsCount: result.targetsCount,
        quotesSucceeded: result.quotesSucceeded,
        quotesFailed: result.quotesFailed,
        fxRatesUpserted: result.fxRatesUpserted,
      },
      "Worker sync-once finished",
    );
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    if (process.env.WORKER_DATABASE_URL) {
      await getWorkerPool().end().catch(() => {});
    }
  }
}

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join("src", "worker", "sync-once.ts"));

if (isDirectExecution) {
  runOnceCli().catch((error) => {
    logger.error(
      { errName: error instanceof Error ? error.name : "UnknownError" },
      "Worker sync-once failed",
    );
    process.exit(1);
  });
}
