import { UuidSchema } from "@/contracts/common";
import { OverrideInstrumentInputSchema } from "@/contracts/instruments";
import {
  deleteInstrumentOverride,
  upsertInstrumentOverride,
} from "@/features/instrument-taxonomy/server/taxonomy-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);
  const { id } = await context.params;

  try {
    const principal = await requirePortfolioPrincipal(request);

    const parsedId = UuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw validationError("Valid instrument UUID id is required.", [
        {
          pointer: "/id",
          code: "VALIDATION_ERROR",
          message: "Expected valid UUID instrument identifier",
        },
      ]);
    }

    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object") {
      throw validationError("Request body must be a JSON object.");
    }

    const parsedBody = OverrideInstrumentInputSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw validationError(
        "Invalid instrument taxonomy override payload.",
        parsedBody.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const instrument = await upsertInstrumentOverride(
      principal.tenantUserId,
      parsedId.data,
      parsedBody.data,
    );

    return Response.json(
      { instrument },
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
        "Failed to upsert instrument override",
      );
    }
    return problemResponse(
      error,
      `/api/instruments/${id}/override`,
      correlationId,
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);
  const { id } = await context.params;

  try {
    const principal = await requirePortfolioPrincipal(request);

    const parsedId = UuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw validationError("Valid instrument UUID id is required.", [
        {
          pointer: "/id",
          code: "VALIDATION_ERROR",
          message: "Expected valid UUID instrument identifier",
        },
      ]);
    }

    const instrument = await deleteInstrumentOverride(
      principal.tenantUserId,
      parsedId.data,
    );

    return Response.json(
      { ok: true, instrument },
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
        "Failed to delete instrument override",
      );
    }
    return problemResponse(
      error,
      `/api/instruments/${id}/override`,
      correlationId,
    );
  }
}
