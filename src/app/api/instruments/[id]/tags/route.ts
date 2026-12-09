import { UuidSchema } from "@/contracts/common";
import { CreateTagInputSchema } from "@/contracts/instruments";
import {
  attachInstrumentTag,
  detachInstrumentTag,
} from "@/features/instrument-taxonomy/server/taxonomy-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function POST(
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
    const parsedBody = CreateTagInputSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw validationError(
        "Custom tag must be between 1 and 50 characters.",
        parsedBody.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const result = await attachInstrumentTag(
      principal.tenantUserId,
      parsedId.data,
      parsedBody.data.name,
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
        "Failed to attach instrument tag",
      );
    }
    return problemResponse(error, `/api/instruments/${id}/tags`, correlationId);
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

    const url = new URL(request.url);
    const queryTagId = url.searchParams.get("tagId");
    const queryTagName = url.searchParams.get("name");
    let tagId = queryTagId;
    let tagName = queryTagName;

    if (!tagId && !tagName) {
      const rawBody = (await request.json().catch(() => null)) as {
        tagId?: unknown;
        name?: unknown;
      } | null;
      if (typeof rawBody?.tagId === "string") {
        tagId = rawBody.tagId;
      }
      if (typeof rawBody?.name === "string") {
        tagName = rawBody.name;
      }
    }

    if (tagId) {
      const parsedTagId = UuidSchema.safeParse(tagId);
      if (!parsedTagId.success) {
        throw validationError("Valid tag UUID tagId is required.", [
          {
            pointer: "/tagId",
            code: "VALIDATION_ERROR",
            message: "Expected valid UUID tag identifier",
          },
        ]);
      }
      const result = await detachInstrumentTag(
        principal.tenantUserId,
        parsedId.data,
        { tagId: parsedTagId.data },
      );
      return Response.json(
        { ok: true, ...result },
        {
          status: 200,
          headers: {
            "X-Request-Id": correlationId,
            "Cache-Control": "no-store",
          },
        },
      );
    }

    if (tagName && tagName.trim().length > 0 && tagName.trim().length <= 50) {
      const result = await detachInstrumentTag(
        principal.tenantUserId,
        parsedId.data,
        { name: tagName },
      );
      return Response.json(
        { ok: true, ...result },
        {
          status: 200,
          headers: {
            "X-Request-Id": correlationId,
            "Cache-Control": "no-store",
          },
        },
      );
    }

    throw validationError("Either tagId UUID or tag name is required.", [
      {
        pointer: "/tagId",
        code: "VALIDATION_ERROR",
        message: "Provide tagId or name to detach tag",
      },
    ]);
  } catch (error) {
    if (!(error instanceof AppError)) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        "Failed to detach instrument tag",
      );
    }
    return problemResponse(error, `/api/instruments/${id}/tags`, correlationId);
  }
}
