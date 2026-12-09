import { ImportPresetSchema } from "@/contracts/import-export";
import { previewImportForUser } from "@/features/csv-import-export/server/import-service";
import { MAX_IMPORT_FILE_BYTES } from "@/features/csv-import-export/server/upload-guard";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError, problemResponse, validationError } from "@/lib/errors";
import { createRequestLogger, getCorrelationId } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const correlationId = getCorrelationId(request.headers);
  const log = createRequestLogger(correlationId);

  try {
    const principal = await requirePortfolioPrincipal(request);

    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_IMPORT_FILE_BYTES + 1024 * 1024) {
        throw new AppError({
          code: "FILE_TOO_LARGE",
          status: 413,
          title: "Payload Too Large",
          detail: "Uploaded request exceeds maximum 10 MB import file limit.",
        });
      }
    }

    const formData = await request.formData().catch(() => null);
    if (!formData) {
      throw validationError("Expected multipart/form-data upload payload.");
    }

    const fileEntry = formData.get("file");
    if (!fileEntry || typeof fileEntry === "string") {
      throw validationError("Missing uploaded file in 'file' form field.", [
        { pointer: "/file", code: "REQUIRED", message: "File is required" },
      ]);
    }

    const presetRaw = formData.get("preset");
    const presetParsed = ImportPresetSchema.safeParse(
      typeof presetRaw === "string" ? presetRaw : "UNIVERSAL_CSV",
    );
    if (!presetParsed.success) {
      throw validationError("Invalid broker import preset.", [
        {
          pointer: "/preset",
          code: "VALIDATION_ERROR",
          message: "Supported presets: UNIVERSAL_CSV, XTB, MBANK, CUSTOM_MAPPING",
        },
      ]);
    }

    let customMapping: Record<string, string> | undefined;
    const rawMapping = formData.get("customMapping");
    if (typeof rawMapping === "string" && rawMapping.trim() !== "") {
      try {
        const parsedJson = JSON.parse(rawMapping) as unknown;
        if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
          throw new Error("Invalid mapping object");
        }
        customMapping = {};
        for (const [k, v] of Object.entries(parsedJson as Record<string, unknown>)) {
          if (typeof v === "string" && v.trim() !== "") {
            customMapping[k] = v.trim();
          }
        }
      } catch {
        throw validationError("Invalid customMapping JSON payload.", [
          {
            pointer: "/customMapping",
            code: "VALIDATION_ERROR",
            message: "customMapping must be a JSON object of canonical -> header mappings",
          },
        ]);
      }
    }

    const rawAccountOverride = formData.get("accountName");
    const overrideAccountName =
      typeof rawAccountOverride === "string" && rawAccountOverride.trim() !== ""
        ? rawAccountOverride.trim()
        : undefined;

    if (fileEntry.size > MAX_IMPORT_FILE_BYTES) {
      throw new AppError({
        code: "FILE_TOO_LARGE",
        status: 413,
        title: "Payload Too Large",
        detail: `File exceeds the maximum allowed upload size of 10 MB (${MAX_IMPORT_FILE_BYTES} bytes).`,
      });
    }

    const arrayBuffer = await fileEntry.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const preview = await previewImportForUser(principal.tenantUserId, {
      preset: presetParsed.data,
      filename: fileEntry.name || "import.csv",
      mimeType: fileEntry.type || "",
      buffer,
      customMapping,
      overrideAccountName,
    });

    log.info(
      {
        userId: principal.tenantUserId,
        preset: preview.preset,
        newCount: preview.summary.newCount,
        duplicateCount: preview.summary.duplicateCount,
        errorCount: preview.summary.errorCount,
      },
      "Import dry-run preview completed",
    );

    return Response.json(preview, {
      status: 200,
      headers: {
        "X-Request-Id": correlationId,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (!(error instanceof AppError)) {
      log.error(
        { errName: error instanceof Error ? error.name : "UnknownError" },
        "Import preview failed",
      );
    }
    return problemResponse(error, "/api/import/preview", correlationId);
  }
}
