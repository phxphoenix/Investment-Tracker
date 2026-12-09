import { UuidSchema } from "@/contracts/common";
import { UpdateTransactionInputSchema } from "@/contracts/transactions";
import {
  deleteTransaction,
  updateTransaction,
} from "@/features/transaction-ledger/server/transactions-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);
  const { id } = await context.params;
  const instance = `/api/transactions/${id}`;

  try {
    const principal = await requirePortfolioPrincipal(request);
    const parsedId = UuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw validationError("Invalid transaction UUID identifier.", [
        { pointer: "/id", code: "VALIDATION_ERROR", message: "Expected UUID" },
      ]);
    }

    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      throw validationError("Request body must be a JSON object.");
    }

    const parsed = UpdateTransactionInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw validationError(
        "Invalid transaction update payload.",
        parsed.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const transaction = await updateTransaction(
      principal.tenantUserId,
      parsedId.data,
      parsed.data,
    );
    log.info(
      {
        tenantUserId: principal.tenantUserId,
        transactionId: transaction.id,
        type: transaction.type,
      },
      "Transaction updated",
    );

    return Response.json(
      { transaction },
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
        "Failed to update transaction",
      );
    }
    return problemResponse(error, instance, correlationId);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);
  const { id } = await context.params;
  const instance = `/api/transactions/${id}`;

  try {
    const principal = await requirePortfolioPrincipal(request);
    const parsedId = UuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw validationError("Invalid transaction UUID identifier.", [
        { pointer: "/id", code: "VALIDATION_ERROR", message: "Expected UUID" },
      ]);
    }

    const result = await deleteTransaction(principal.tenantUserId, parsedId.data);
    log.info(
      { tenantUserId: principal.tenantUserId, transactionId: result.id },
      "Transaction deleted",
    );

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
        "Failed to delete transaction",
      );
    }
    return problemResponse(error, instance, correlationId);
  }
}
