import { StartImpersonationInputSchema } from "@/contracts/admin";
import { startAdminImpersonation } from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  buildImpersonationSetCookieHeader,
  handleAdminRoute,
  parseJsonBody,
} from "@/features/admin-console/server/route-helpers";
import { IMPERSONATION_COOKIE_NAME } from "@/lib/auth-guards";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/impersonation/start",
    "Failed to start consent-based impersonation",
    async ({ admin, correlationId }) => {
      const input = await parseJsonBody(
        request,
        StartImpersonationInputSchema,
        "Valid support consent token is required.",
      );
      const result = await startAdminImpersonation(admin, input.consentToken);
      return adminJsonResponse(result.status, correlationId, 200, {
        "Set-Cookie": buildImpersonationSetCookieHeader(
          IMPERSONATION_COOKIE_NAME,
          result.cookieValue,
          result.maxAgeSeconds,
        ),
      });
    },
  );
}
