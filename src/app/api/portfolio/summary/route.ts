import {
  getPortfolioDashboardData,
  PortfolioSummaryRouteQuerySchema,
} from "@/features/portfolio-dashboard/server/dashboard-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";
import { withHttpTelemetry } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return withHttpTelemetry("/api/portfolio/summary", "GET", async () => {
    const correlationId = getCorrelationId(request.headers);
    const log = createRequestLogger(correlationId);

    try {
      const principal = await requirePortfolioPrincipal(request);
      const url = new URL(request.url);
      const rawQuery = {
        accountId: url.searchParams.get("accountId") ?? undefined,
        assetClass: url.searchParams.get("assetClass") ?? undefined,
        mic: url.searchParams.get("mic") ?? undefined,
        exposureRegion: url.searchParams.get("exposureRegion") ?? undefined,
        currency: url.searchParams.get("currency") ?? undefined,
        tag: url.searchParams.get("tag") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      };

      const parsed = PortfolioSummaryRouteQuerySchema.safeParse(rawQuery);
      if (!parsed.success) {
        throw validationError(
          "Invalid portfolio summary filter parameters.",
          parsed.error.issues.map((issue) => ({
            pointer: `/${issue.path.join("/")}`,
            code: "VALIDATION_ERROR",
            message: issue.message,
          })),
        );
      }

      const summary = await getPortfolioDashboardData(principal, parsed.data);

      return Response.json(summary, {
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
          "Failed to compute portfolio summary",
        );
      }
      return problemResponse(error, "/api/portfolio/summary", correlationId);
    }
  });
}
