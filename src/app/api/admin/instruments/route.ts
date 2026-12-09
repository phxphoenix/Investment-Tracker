import { CreateInstrumentInputSchema } from "@/contracts/instruments";
import { AdminInstrumentListQuerySchema } from "@/features/admin-console/contracts";
import {
  createAdminInstrument,
  listAdminInstruments,
} from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  handleAdminRoute,
  parseJsonBody,
} from "@/features/admin-console/server/route-helpers";
import { validationError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/instruments",
    "Failed to list global instruments",
    async ({ correlationId }) => {
      const url = new URL(request.url);
      const parsed = AdminInstrumentListQuerySchema.safeParse({
        q: url.searchParams.get("q") ?? undefined,
        assetClass: url.searchParams.get("assetClass") ?? undefined,
        activeOnly: url.searchParams.get("activeOnly") ?? undefined,
      });
      if (!parsed.success) {
        throw validationError(
          "Invalid instrument query parameters.",
          parsed.error.issues.map((issue) => ({
            pointer: `/${issue.path.join("/")}`,
            code: "VALIDATION_ERROR",
            message: issue.message,
          })),
        );
      }

      const instruments = await listAdminInstruments(parsed.data);
      return adminJsonResponse({ instruments }, correlationId);
    },
  );
}

export async function POST(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/instruments",
    "Failed to create global instrument",
    async ({ admin, correlationId }) => {
      const input = await parseJsonBody(
        request,
        CreateInstrumentInputSchema,
        "Invalid global instrument payload.",
      );
      const created = await createAdminInstrument(admin, input);
      return adminJsonResponse({ instrument: created }, correlationId, 201);
    },
  );
}
