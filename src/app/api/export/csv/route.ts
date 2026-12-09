import { UuidSchema } from "@/contracts/common";
import { exportTransactionsToUniversalCsv } from "@/features/csv-import-export/server/export-csv";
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
    const accountIdParam = url.searchParams.get("accountId")?.trim();

    let accountId: string | undefined;
    if (accountIdParam) {
      const parsedUuid = UuidSchema.safeParse(accountIdParam);
      if (!parsedUuid.success) {
        throw validationError("Invalid accountId filter UUID.", [
          {
            pointer: "/accountId",
            code: "VALIDATION_ERROR",
            message: "Expected UUID account identifier",
          },
        ]);
      }
      accountId = parsedUuid.data;
    }

    const csv = await exportTransactionsToUniversalCsv(principal.tenantUserId, {
      accountId,
    });
    const dateStamp = new Date().toISOString().slice(0, 10);

    log.info(
      { userId: principal.tenantUserId, filteredByAccount: Boolean(accountId) },
      "Exported Universal CSV ledger",
    );

    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="vestra-universal-export-${dateStamp}.csv"`,
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": correlationId,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (!(error instanceof AppError)) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        "Universal CSV export failed",
      );
    }
    return problemResponse(error, "/api/export/csv", correlationId);
  }
}
