import { ListInstrumentsQuerySchema } from "@/contracts/instruments";
import { listInstrumentsForUser } from "@/features/instrument-taxonomy/server/taxonomy-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const principal = await requirePortfolioPrincipal(request);
    const url = new URL(request.url);
    const rawQuery = {
      q: url.searchParams.get("q") ?? undefined,
      assetClass: url.searchParams.get("assetClass") ?? undefined,
      mic: url.searchParams.get("mic") ?? undefined,
      currency: url.searchParams.get("currency") ?? undefined,
    };

    const parsed = ListInstrumentsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw validationError(
        "Invalid instrument filter query parameters.",
        parsed.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const instruments = await listInstrumentsForUser(
      principal.tenantUserId,
      parsed.data,
    );

    return Response.json(
      { instruments },
      {
        status: 200,
        headers: {
          "X-Request-Id": correlationId,
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    if (!(error instanceof AppError)) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        "Failed to list instruments",
      );
    }
    return problemResponse(error, "/api/instruments", correlationId);
  }
}
