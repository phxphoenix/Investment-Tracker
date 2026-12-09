import type { ZodType, ZodTypeDef } from "zod";
import { UuidSchema } from "@/contracts/common";
import { requireAdmin, type AdminPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export function adminJsonResponse(
  body: unknown,
  correlationId: string,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(body, {
    status,
    headers: {
      "X-Request-Id": correlationId,
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

export async function handleAdminRoute(
  request: Request,
  instance: string,
  errorLabel: string,
  handler: (ctx: {
    admin: AdminPrincipal;
    correlationId: string;
  }) => Promise<Response>,
): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const admin = await requireAdmin(request);
    return await handler({ admin, correlationId });
  } catch (error) {
    if (!(error instanceof AppError)) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        errorLabel,
      );
    }
    return problemResponse(error, instance, correlationId);
  }
}

export function parseUuidPathParam(value: string, label = "id"): string {
  const parsed = UuidSchema.safeParse(value);
  if (!parsed.success) {
    throw validationError(`Invalid UUID parameter: ${label}.`, [
      {
        pointer: `/${label}`,
        code: "VALIDATION_ERROR",
        message: "Expected valid UUID",
      },
    ]);
  }
  return parsed.data;
}

export async function parseJsonBody<T>(
  request: Request,
  schema: ZodType<T, ZodTypeDef, unknown>,
  errorDetail = "Request payload validation failed.",
  allowEmptyObject = false,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    if (allowEmptyObject) {
      raw = {};
    } else {
      throw validationError("Request body must be valid JSON.");
    }
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw validationError(
      errorDetail,
      parsed.error.issues.map((issue) => ({
        pointer: `/${issue.path.join("/")}`,
        code: "VALIDATION_ERROR",
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}

export function buildImpersonationSetCookieHeader(
  cookieName: string,
  value: string,
  maxAgeSeconds: number,
): string {
  const parts = [
    `${cookieName}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (process.env.NODE_ENV === "production") {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildImpersonationClearCookieHeader(cookieName: string): string {
  const parts = [
    `${cookieName}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (process.env.NODE_ENV === "production") {
    parts.push("Secure");
  }
  return parts.join("; ");
}
