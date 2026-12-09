import { CreateInviteInputSchema } from "@/contracts/admin";
import {
  createAdminInvite,
  listInvites,
} from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  handleAdminRoute,
  parseJsonBody,
} from "@/features/admin-console/server/route-helpers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/invites",
    "Failed to list invite codes",
    async ({ correlationId }) => {
      const invites = await listInvites();
      return adminJsonResponse({ invites }, correlationId);
    },
  );
}

export async function POST(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/invites",
    "Failed to create invite code",
    async ({ admin, correlationId }) => {
      const input = await parseJsonBody(
        request,
        CreateInviteInputSchema,
        "Invalid invite code creation payload.",
        true,
      );
      const created = await createAdminInvite(admin, input.expiresInDays);
      return adminJsonResponse(created, correlationId, 201);
    },
  );
}
