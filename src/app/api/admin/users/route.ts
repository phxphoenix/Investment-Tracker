import { listAdminUsers } from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  handleAdminRoute,
} from "@/features/admin-console/server/route-helpers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/users",
    "Failed to list user access metadata",
    async ({ correlationId }) => {
      const users = await listAdminUsers();
      return adminJsonResponse({ users }, correlationId);
    },
  );
}
