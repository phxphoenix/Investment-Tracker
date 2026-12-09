import { stopAdminImpersonation } from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  buildImpersonationClearCookieHeader,
  handleAdminRoute,
} from "@/features/admin-console/server/route-helpers";
import { IMPERSONATION_COOKIE_NAME } from "@/lib/auth-guards";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/impersonation/stop",
    "Failed to stop consent-based impersonation",
    async ({ admin, correlationId }) => {
      const status = await stopAdminImpersonation(
        admin,
        request.headers.get("cookie"),
      );
      return adminJsonResponse(status, correlationId, 200, {
        "Set-Cookie": buildImpersonationClearCookieHeader(
          IMPERSONATION_COOKIE_NAME,
        ),
      });
    },
  );
}
