import { ImportCommitInputSchema } from "@/contracts/import-export";
import { commitImportForUser } from "@/features/csv-import-export/server/import-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";
import { withHttpTelemetry } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

const MAX_IMPORT_COMMIT_BODY_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_IMPORT_COMMIT_ROWS = 5000;

function payloadTooLargeError(): AppError {
  return new AppError({
    code: "FILE_TOO_LARGE",
    status: 413,
    title: "Payload Too Large",
    detail: `Import commit payload exceeds the maximum allowed size of 10 MB (${MAX_IMPORT_COMMIT_BODY_BYTES} bytes).`,
  });
}

export async function POST(request: Request): Promise<Response> {
  return withHttpTelemetry("/api/import/commit", "POST", async () => {
    const correlationId = getCorrelationId(request.headers);
    const log = createRequestLogger(correlationId);

    try {
      const principal = await requirePortfolioPrincipal(request);

      const contentLengthHeader = request.headers.get("content-length");
      if (contentLengthHeader) {
        const declaredLength = Number(contentLengthHeader);
        if (Number.isFinite(declaredLength) && declaredLength > MAX_IMPORT_COMMIT_BODY_BYTES) {
          throw payloadTooLargeError();
        }
      }

      const rawText = await request.text().catch(() => null);
      if (rawText === null) {
        throw validationError("Expected JSON request body.");
      }

      if (Buffer.byteLength(rawText, "utf8") > MAX_IMPORT_COMMIT_BODY_BYTES) {
        throw payloadTooLargeError();
      }

      let rawBody: unknown;
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        throw validationError("Expected JSON request body.");
      }

      if (!rawBody || typeof rawBody !== "object") {
        throw validationError("Expected JSON request body.");
      }

      // Fast-fail oversized rows arrays before invoking Zod schema parsing (GHSA-mrhx-c7xc-m3w5 defense-in-depth)
      const candidateRows = (rawBody as { rows?: unknown }).rows;
      if (Array.isArray(candidateRows) && candidateRows.length > MAX_IMPORT_COMMIT_ROWS) {
        throw validationError(
          `Import commit payload exceeds maximum ${MAX_IMPORT_COMMIT_ROWS} rows per batch.`,
          [
            {
              pointer: "/rows",
              code: "TOO_BIG",
              message: `Maximum ${MAX_IMPORT_COMMIT_ROWS} rows allowed per commit batch`,
            },
          ],
        );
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
  });
}
