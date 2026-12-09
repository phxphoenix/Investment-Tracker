import { AdminUpdateInstrumentBodySchema } from "@/features/admin-console/contracts";
import { updateAdminInstrument } from "@/features/admin-console/server/admin-service";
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
    `/api/admin/instruments/${id}`,
    "Failed to update global instrument",
    async ({ admin, correlationId }) => {
      const instrumentId = parseUuidPathParam(id, "id");
      const input = await parseJsonBody(
        request,
        AdminUpdateInstrumentBodySchema,
        "Invalid global instrument update payload.",
      );
      const updated = await updateAdminInstrument(admin, instrumentId, input);
      return adminJsonResponse({ instrument: updated }, correlationId);
    },
  );
}
