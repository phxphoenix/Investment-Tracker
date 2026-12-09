import { triggerManualMarketSync } from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  handleAdminRoute,
} from "@/features/admin-console/server/route-helpers";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/data-health/sync",
    "Failed to trigger manual market sync",
    async ({ admin, correlationId }) => {
      const result = await triggerManualMarketSync(admin);
      return adminJsonResponse(result, correlationId);
    },
  );
}
