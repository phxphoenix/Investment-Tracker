import { FxResolveQuerySchema } from "@/contracts/transactions";
import { getDb } from "@/db";
import { resolveFxRateForDate } from "@/features/market-data/fx-resolver";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    await requirePortfolioPrincipal(request);
    const url = new URL(request.url);
    const parsed = FxResolveQuerySchema.safeParse({
      currency: url.searchParams.get("currency") ?? "",
      date: url.searchParams.get("date") ?? "",
    });

    if (!parsed.success) {
      throw validationError(
        "Invalid FX resolution query parameters.",
        parsed.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const resolved = await resolveFxRateForDate(
      getDb(),
      parsed.data.currency,
      parsed.data.date,
    );

    return Response.json(resolved, {
      status: 200,
      headers: {
        "X-Request-Id": correlationId,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (!(error instanceof AppError)) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        "Failed to resolve FX rate",
      );
    }
    return problemResponse(error, "/api/fx/resolve", correlationId);
  }
}
