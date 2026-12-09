import { createHash, timingSafeEqual } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { problemResponse, unauthorizedError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";
import { withHttpTelemetry, withSpan } from "@/lib/telemetry";
import { runMarketSync } from "@/worker/sync-runner";

export const dynamic = "force-dynamic";

function extractWorkerToken(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  const direct = headers.get("x-worker-secret")?.trim();
  return direct && direct.length > 0 ? direct : null;
}

function constantTimeSecretMatch(provided: string, expected: string): boolean {
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export async function POST(request: Request): Promise<Response> {
  return withHttpTelemetry("/api/internal/sync", "POST", async () => {
    const correlationId = getCorrelationId(request.headers);
    const log = createRequestLogger(correlationId);
    const instance = new URL(request.url).pathname;

    try {
      const env = getServerEnv();
      const expectedSecret = process.env.WORKER_SECRET ?? env.WORKER_SECRET;
      const providedToken = extractWorkerToken(request.headers);

      if (
        !expectedSecret ||
        expectedSecret.length < 16 ||
        !providedToken ||
        !constantTimeSecretMatch(providedToken, expectedSecret)
      ) {
        log.warn("Rejected unauthorized /api/internal/sync request");
        return problemResponse(
          unauthorizedError("Invalid or missing worker credentials."),
          instance,
          correlationId,
        );
      }

      const summary = await withSpan("api.internal.sync", {}, () =>
        runMarketSync({ signal: request.signal }),
      );

      return Response.json(summary, {
        status: 200,
        headers: {
          "X-Request-Id": correlationId,
          "Cache-Control": "no-store",
        },
      });
    } catch (error) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        "Internal sync endpoint failed",
      );
      return problemResponse(error, instance, correlationId);
    }
  });
}
