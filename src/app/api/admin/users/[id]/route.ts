import { AdminUpdateUserBodySchema } from "@/features/admin-console/contracts";
import { updateAdminUser } from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  handleAdminRoute,
  parseJsonBody,
  parseUuidPathParam,
} from "@/features/admin-console/server/route-helpers";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  return handleAdminRoute(
    request,
    `/api/admin/users/${id}`,
    "Failed to update user access metadata",
    async ({ admin, correlationId }) => {
      const userId = parseUuidPathParam(id, "id");
      const input = await parseJsonBody(
        request,
        AdminUpdateUserBodySchema,
        "Invalid user access update payload.",
      );
      const user = await updateAdminUser(admin, userId, input);
      return adminJsonResponse({ user }, correlationId);
    },
  );
}
