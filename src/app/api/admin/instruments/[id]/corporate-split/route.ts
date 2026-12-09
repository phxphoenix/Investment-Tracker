import { AdminCorporateSplitBodySchema } from "@/features/admin-console/contracts";
import { recordCorporateSplit } from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  handleAdminRoute,
  parseJsonBody,
  parseUuidPathParam,
} from "@/features/admin-console/server/route-helpers";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  return handleAdminRoute(
    request,
    `/api/admin/instruments/${id}/corporate-split`,
    "Failed to publish corporate split action",
    async ({ admin, correlationId }) => {
      const instrumentId = parseUuidPathParam(id, "id");
      const input = await parseJsonBody(
        request,
        AdminCorporateSplitBodySchema,
        "Invalid corporate split payload.",
      );
      const corporateAction = await recordCorporateSplit(
        admin,
        instrumentId,
        input,
      );
      return adminJsonResponse({ corporateAction }, correlationId, 201);
    },
  );
}
