import { AdminAuditLogsQuerySchema } from "@/features/admin-console/contracts";
import { listAdminAuditLogs } from "@/features/admin-console/server/admin-service";
import {
  adminJsonResponse,
  handleAdminRoute,
} from "@/features/admin-console/server/route-helpers";
import { validationError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return handleAdminRoute(
    request,
    "/api/admin/audit-logs",
    "Failed to fetch immutable admin audit logs",
    async ({ correlationId }) => {
      const url = new URL(request.url);
      const parsed = AdminAuditLogsQuerySchema.safeParse({
        page: url.searchParams.get("page") ?? undefined,
        limit: url.searchParams.get("limit") ?? undefined,
        action: url.searchParams.get("action") ?? undefined,
      });
      if (!parsed.success) {
        throw validationError(
          "Invalid audit log pagination parameters.",
          parsed.error.issues.map((issue) => ({
            pointer: `/${issue.path.join("/")}`,
            code: "VALIDATION_ERROR",
            message: issue.message,
          })),
        );
      }

      const page = await listAdminAuditLogs(parsed.data);
      return adminJsonResponse(page, correlationId);
    },
  );
}
