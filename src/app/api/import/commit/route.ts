import { ImportCommitInputSchema } from "@/contracts/import-export";
import { commitImportForUser } from "@/features/csv-import-export/server/import-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const principal = await requirePortfolioPrincipal(request);
    const rawBody = await request.json().catch(() => null);
    if (!rawBody) {
      throw validationError("Expected JSON request body.");
    }

    const parsed = ImportCommitInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw validationError(
        "Invalid import commit payload.",
        parsed.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const result = await commitImportForUser(principal.tenantUserId, parsed.data);

    log.info(
      {
        userId: principal.tenantUserId,
        batchId: result.batchId,
        insertedRows: result.insertedRows,
        duplicateRows: result.duplicateRows,
      },
      "Import batch committed",
    );

    return Response.json(result, {
      status: 201,
      headers: {
        "X-Request-Id": correlationId,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (!(error instanceof AppError)) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        "Import commit failed",
      );
    }
    return problemResponse(error, "/api/import/commit", correlationId);
  }
}
