import { z } from "zod";
import { ZERO, d } from "@/lib/decimal";

export const UuidSchema = z.string().uuid();

export const DecimalStringSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,12})?$/, "Expected non-negative decimal string");

export const PositiveDecimalStringSchema = DecimalStringSchema.refine((v) => {
  try {
    return d(v).gt(ZERO);
  } catch {
    return false;
  }
}, "Expected strictly positive decimal");

export const CurrencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Expected 3-letter ISO currency code");

export const ApiErrorCodeSchema = z.enum([
  "VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "INSUFFICIENT_HOLDINGS",
  "INVITE_REQUIRED",
  "INVITE_INVALID",
  "ADMIN_CONSENT_REQUIRED",
  "CONSENT_INVALID",
  "ACCOUNT_NOT_EMPTY",
  "FILE_TOO_LARGE",
  "UNSUPPORTED_FILE_TYPE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
]);

export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export interface ProblemFieldError {
  pointer: string;
  code: string;
  message: string;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  traceId: string;
  code: ApiErrorCode;
  errors?: ProblemFieldError[];
}

export const CursorPaginationQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
