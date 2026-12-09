import { CreateConsentInputSchema } from "@/contracts/auth";
import { UuidSchema } from "@/contracts/common";
import {
  createSupportConsent,
  listSupportConsents,
  revokeSupportConsent,
} from "@/features/auth-access/server/consent-service";
import { requireDirectUserPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const user = await requireDirectUserPrincipal(request);
    const consents = await listSupportConsents(user.id);
    return Response.json(
      { consents },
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
        "Failed to list support consents",
      );
    }
    return problemResponse(error, "/api/auth/consent", correlationId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const user = await requireDirectUserPrincipal(request);
    const rawBody = await request.json().catch(() => ({}));
    const parsed = CreateConsentInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw validationError(
        "Invalid support consent TTL window.",
        parsed.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const created = await createSupportConsent(user.id, parsed.data.ttlMinutes);
    log.info({ userId: user.id, consentId: created.id }, "Support consent issued");
    return Response.json(created, {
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
        "Failed to create support consent",
      );
    }
    return problemResponse(error, "/api/auth/consent", correlationId);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const user = await requireDirectUserPrincipal(request);
    const url = new URL(request.url);
    let rawId = url.searchParams.get("id");
    if (!rawId) {
      const jsonBody = (await request.json().catch(() => null)) as {
        id?: string;
      } | null;
      rawId = jsonBody?.id ?? null;
    }

    const parsedId = UuidSchema.safeParse(rawId);
    if (!parsedId.success) {
      throw validationError("Valid consent UUID id is required.", [
        {
          pointer: "/id",
          code: "VALIDATION_ERROR",
          message: "Expected UUID consent identifier",
        },
      ]);
    }

    const revoked = await revokeSupportConsent(user.id, parsedId.data);
    log.info({ userId: user.id, consentId: revoked.id }, "Support consent revoked");
    return Response.json(
      { ok: true, id: revoked.id },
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
        "Failed to revoke support consent",
      );
    }
    return problemResponse(error, "/api/auth/consent", correlationId);
  }
}
