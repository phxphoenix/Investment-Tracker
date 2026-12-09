import { CreateAccountInputSchema } from "@/contracts/accounts";
import {
  createAccount,
  listAccounts,
} from "@/features/transaction-ledger/server/accounts-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const principal = await requirePortfolioPrincipal(request);
    const accounts = await listAccounts(principal.tenantUserId);

    return Response.json(
      { accounts },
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
        "Failed to list logical accounts",
      );
    }
    return problemResponse(error, "/api/accounts", correlationId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const principal = await requirePortfolioPrincipal(request);
    const rawBody = await request.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      throw validationError("Request body must be a JSON object.");
    }

    const parsed = CreateAccountInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw validationError(
        "Invalid logical account payload.",
        parsed.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const account = await createAccount(principal.tenantUserId, parsed.data);
    log.info(
      { tenantUserId: principal.tenantUserId, accountId: account.id },
      "Logical account created",
    );

    return Response.json(
      { account },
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
        "Failed to create logical account",
      );
    }
    return problemResponse(error, "/api/accounts", correlationId);
  }
}
