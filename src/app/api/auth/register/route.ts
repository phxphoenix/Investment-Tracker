import { RegisterInputSchema } from "@/contracts/auth";
import { registerWithInviteGate } from "@/features/auth-access/server/invite-service";
import { extractClientIp, hashClientIp } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

const REGISTER_WINDOW_MS = 60_000;
const REGISTER_MAX_ATTEMPTS = 10;
const REGISTER_MAX_TRACKED_IPS = 10_000;
const registerAttempts = new Map<string, { count: number; resetAt: number }>();

function pruneRegisterAttempts(now: number): void {
  for (const [key, entry] of registerAttempts) {
    if (entry.resetAt <= now) {
      registerAttempts.delete(key);
    }
  }
  while (registerAttempts.size >= REGISTER_MAX_TRACKED_IPS) {
    const oldestKey = registerAttempts.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    registerAttempts.delete(oldestKey);
  }
}

function checkRegisterRateLimit(ipHash: string): void {
  if (process.env.NODE_ENV === "test") {
    return;
  }
  const now = Date.now();
  const current = registerAttempts.get(ipHash);
  if (!current || current.resetAt <= now) {
    if (registerAttempts.size >= REGISTER_MAX_TRACKED_IPS) {
      pruneRegisterAttempts(now);
    }
    registerAttempts.set(ipHash, { count: 1, resetAt: now + REGISTER_WINDOW_MS });
    return;
  }
  if (current.count >= REGISTER_MAX_ATTEMPTS) {
    throw new AppError({
      code: "RATE_LIMITED",
      status: 429,
      title: "Too Many Requests",
      detail: "Too many registration attempts. Please try again shortly.",
    });
  }
  current.count += 1;
}

export async function POST(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const ipHash = hashClientIp(extractClientIp(request.headers));
    checkRegisterRateLimit(ipHash);

    const rawJson = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) {
      throw validationError("Request body must be a JSON object.");
    }

    const normalizedPayload = {
      ...rawJson,
      inviteCode:
        typeof rawJson.inviteCode === "string" && rawJson.inviteCode.trim() === ""
          ? undefined
          : rawJson.inviteCode,
    };

    const parsed = RegisterInputSchema.safeParse(normalizedPayload);
    if (!parsed.success) {
      throw validationError(
        "Invalid registration payload.",
        parsed.error.issues.map((issue) => ({
          pointer: `/${issue.path.join("/")}`,
          code: "VALIDATION_ERROR",
          message: issue.message,
        })),
      );
    }

    const { user, responseHeaders } = await registerWithInviteGate(
      parsed.data,
      request.headers,
    );

    const outHeaders = new Headers({
      "Content-Type": "application/json",
      "X-Request-Id": correlationId,
      "Cache-Control": "no-store",
    });

    const setCookies =
      typeof responseHeaders.getSetCookie === "function"
        ? responseHeaders.getSetCookie()
        : [];
    if (setCookies.length > 0) {
      for (const cookie of setCookies) {
        outHeaders.append("Set-Cookie", cookie);
      }
    } else {
      const singleCookie = responseHeaders.get("set-cookie");
      if (singleCookie) {
        outHeaders.append("Set-Cookie", singleCookie);
      }
    }

    log.info({ userId: user.id }, "User registered via invite gate");
    return new Response(JSON.stringify({ user }), {
      status: 201,
      headers: outHeaders,
    });
  } catch (error) {
    if (!(error instanceof AppError)) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        "Unexpected registration failure",
      );
    }
    return problemResponse(error, "/api/auth/register", correlationId);
  }
}
