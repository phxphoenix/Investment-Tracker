import { UpdateAccountInputSchema } from "@/contracts/accounts";
import { UuidSchema } from "@/contracts/common";
import {
  deleteAccount,
  updateAccount,
} from "@/features/transaction-ledger/server/accounts-service";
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
  const instance = `/api/accounts/${id}`;

  try {
    const principal = await requirePortfolioPrincipal(request);
    const parsedId = UuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw validationError("Invalid account UUID identifier.", [
        { pointer: "/id", code: "VALIDATION_ERROR", message: "Expected UUID" },
      ]);
    }

    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      throw validationError("Request body must be a JSON object.");
    }

    const parsed = UpdateAccountInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw validationError(
        "Invalid logical account update payload.",
        parsed.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const account = await updateAccount(
      principal.tenantUserId,
      parsedId.data,
      parsed.data,
    );
    log.info(
      { tenantUserId: principal.tenantUserId, accountId: account.id },
      "Logical account updated",
    );

    return Response.json(
      { account },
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
        "Failed to update logical account",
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
  const instance = `/api/accounts/${id}`;

  try {
    const principal = await requirePortfolioPrincipal(request);
    const parsedId = UuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw validationError("Invalid account UUID identifier.", [
        { pointer: "/id", code: "VALIDATION_ERROR", message: "Expected UUID" },
      ]);
    }

    const result = await deleteAccount(principal.tenantUserId, parsedId.data);
    log.info(
      { tenantUserId: principal.tenantUserId, accountId: result.id },
      "Logical account deleted",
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
        "Failed to delete logical account",
      );
    }
    return problemResponse(error, instance, correlationId);
  }
}
