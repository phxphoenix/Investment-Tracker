import { desc, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { marketPrices, marketSyncLogs } from "@/db/schema";
import { getServerEnv } from "@/lib/env";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const env = getServerEnv();
    const db = getDb();

    await Promise.race([
      db.execute(sql`SELECT 1`),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Health DB timeout")), 2_000),
      ),
    ]);

    const [latestSync] = await db
      .select({ finishedAt: marketSyncLogs.finishedAt, startedAt: marketSyncLogs.startedAt })
      .from(marketSyncLogs)
      .orderBy(desc(marketSyncLogs.startedAt))
      .limit(1);

    const staleCutoff = new Date(
      Date.now() - env.STALE_QUOTE_MINUTES * 60_000,
    );
    const [staleRow] = await db
      .select({
        count: sql<number>`count(*)::int`,
      })
      .from(marketPrices)
      .where(
        sql`${marketPrices.status} = 'ERROR' OR ${marketPrices.fetchedAt} < ${staleCutoff}`,
      );

    return Response.json(
      {
        ok: true,
        db: "up",
        lastSyncAt:
          (latestSync?.finishedAt ?? latestSync?.startedAt)?.toISOString() ??
          null,
        staleCount: staleRow?.count ?? 0,
      },
      {
        status: 200,
        headers: {
          "X-Request-Id": correlationId,
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    log.error(
      { errName: error instanceof Error ? error.name : "UnknownError" },
      "Health check degraded",
    );
    return Response.json(
      {
        ok: false,
        db: "down",
        lastSyncAt: null,
        staleCount: 0,
      },
      {
        status: 503,
        headers: {
          "X-Request-Id": correlationId,
          "Cache-Control": "no-store",
        },
      },
    );
  }
}
