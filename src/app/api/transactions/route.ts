import {
  CreateTransactionInputSchema,
  ListTransactionsQuerySchema,
} from "@/contracts/transactions";
import {
  createTransaction,
  listTransactions,
} from "@/features/transaction-ledger/server/transactions-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";
import { withHttpTelemetry } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return withHttpTelemetry("/api/transactions", "GET", async () => {
    const correlationId = getCorrelationId(request.headers);
    const log = createRequestLogger(correlationId);

    try {
      const principal = await requirePortfolioPrincipal(request);
      const url = new URL(request.url);
      const parsedQuery = ListTransactionsQuerySchema.safeParse({
        accountId: url.searchParams.get("accountId") || undefined,
        instrumentId: url.searchParams.get("instrumentId") || undefined,
        type: url.searchParams.get("type") || undefined,
        cursor: url.searchParams.get("cursor") || undefined,
        limit: url.searchParams.get("limit") || undefined,
      });

      if (!parsedQuery.success) {
        throw validationError(
          "Invalid transaction query parameters.",
          parsedQuery.error.issues.map((issue) => ({
            pointer: `/${issue.path.join("/")}`,
            code: "VALIDATION_ERROR",
            message: issue.message,
          })),
        );
      }

      const result = await listTransactions(principal.tenantUserId, parsedQuery.data);
      return Response.json(result, {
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
          "Failed to list transactions",
        );
      }
      return problemResponse(error, "/api/transactions", correlationId);
    }
  });
}

export async function POST(request: Request): Promise<Response> {
  return withHttpTelemetry("/api/transactions", "POST", async () => {
    const correlationId = getCorrelationId(request.headers);
    const log = createRequestLogger(correlationId);

    try {
      const principal = await requirePortfolioPrincipal(request);
      const rawBody = await request.json().catch(() => null);
      if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
        throw validationError("Request body must be a JSON object.");
      }

      const parsed = CreateTransactionInputSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw validationError(
          "Invalid transaction payload.",
          parsed.error.issues.map((issue) => ({
            pointer: `/${issue.path.join("/")}`,
            code: "VALIDATION_ERROR",
            message: issue.message,
          })),
        );
      }

      const transaction = await createTransaction(
        principal.tenantUserId,
        parsed.data,
      );
      log.info(
        {
          tenantUserId: principal.tenantUserId,
          transactionId: transaction.id,
          type: transaction.type,
        },
        "Transaction recorded",
      );

      return Response.json(
        { transaction },
        {
          status: 201,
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
          "Failed to create transaction",
        );
      }
      return problemResponse(error, "/api/transactions", correlationId);
    }
  });
}
