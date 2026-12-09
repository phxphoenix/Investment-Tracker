import type { ApiErrorCode, ProblemDetails, ProblemFieldError } from "@/contracts/common";

export const PROBLEM_BASE_URI = "https://vestraledger.local/problems";

export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly type: string;
  readonly errors?: ProblemFieldError[];

  constructor(options: {
    code: ApiErrorCode;
    status: number;
    title: string;
    detail: string;
    type?: string;
    errors?: ProblemFieldError[];
    cause?: unknown;
  }) {
    super(options.detail, { cause: options.cause });
    this.name = "AppError";
    this.code = options.code;
    this.status = options.status;
    this.title = options.title;
    this.detail = options.detail;
    this.type =
      options.type ??
      `${PROBLEM_BASE_URI}/${options.code.toLowerCase().replace(/_/g, "-")}`;
    this.errors = options.errors;
  }
}

export function toProblemDetails(
  error: unknown,
  instance: string,
  traceId: string,
): ProblemDetails {
  if (error instanceof AppError) {
    return {
      type: error.type,
      title: error.title,
      status: error.status,
      detail: error.detail,
      instance,
      traceId,
      code: error.code,
      ...(error.errors && error.errors.length > 0 ? { errors: error.errors } : {}),
    };
  }

  return {
    type: `${PROBLEM_BASE_URI}/internal-error`,
    title: "Internal Server Error",
    status: 500,
    detail: "An unexpected error occurred while processing your request.",
    instance,
    traceId,
    code: "INTERNAL_ERROR",
  };
}

export function problemResponse(
  error: unknown,
  instance: string,
  traceId: string,
): Response {
  const body = toProblemDetails(error, instance, traceId);
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: {
      "Content-Type": "application/problem+json",
      "X-Request-Id": traceId,
    },
  });
}

export function validationError(
  detail: string,
  errors?: ProblemFieldError[],
  code: ApiErrorCode = "VALIDATION_ERROR",
): AppError {
  return new AppError({
    code,
    status: 422,
    title: "Validation Failed",
    detail,
    errors,
  });
}

export function unauthorizedError(detail = "Authentication required."): AppError {
  return new AppError({
    code: "UNAUTHORIZED",
    status: 401,
    title: "Unauthorized",
    detail,
  });
}

export function forbiddenError(
  detail = "You do not have permission to access this resource.",
  code: ApiErrorCode = "FORBIDDEN",
): AppError {
  return new AppError({
    code,
    status: 403,
    title: "Forbidden",
    detail,
  });
}

export function notFoundError(detail = "Resource not found."): AppError {
  return new AppError({
    code: "NOT_FOUND",
    status: 404,
    title: "Not Found",
    detail,
  });
}

export function conflictError(
  detail: string,
  code: ApiErrorCode = "CONFLICT",
): AppError {
  return new AppError({
    code,
    status: 409,
    title: "Conflict",
    detail,
  });
}
