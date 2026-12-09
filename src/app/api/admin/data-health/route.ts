import { getMarketDataHealth } from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  handleAdminRoute,
} from "@/features/admin-console/server/route-helpers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/data-health",
    "Failed to fetch market data health telemetry",
    async ({ correlationId }) => {
      const dataHealth = await getMarketDataHealth();
      return adminJsonResponse(dataHealth, correlationId);
    },
  );
}
