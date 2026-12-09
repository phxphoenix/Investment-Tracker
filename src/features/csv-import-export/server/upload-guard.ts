import path from "node:path";
import type { ImportPreset } from "@/contracts/import-export";
import { AppError, validationError } from "@/lib/errors";
import { getFeatureFlags } from "@/lib/feature-flags";

export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB (AC-15)
export const MAX_XLSX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB zip-bomb cap
const MAX_ZIP_ENTRIES = 10_000;

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CD_ENTRY_SIGNATURE = 0x02014b50;

const ALLOWED_CSV_MIMES = new Set([
  "",
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.ms-excel",
  "application/octet-stream",
]);

const ALLOWED_XLSX_MIMES = new Set([
  "",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/octet-stream",
]);

export interface UploadValidationInput {
  filename: string;
  mimeType: string;
  buffer: Buffer;
  preset: ImportPreset;
}

export interface ValidatedUpload {
  extension: ".csv" | ".xlsx";
  safeFilename: string;
}

function isZipSignature(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  );
}

/**
 * Inspects ZIP End of Central Directory (EOCD) and Central Directory headers in pure
 * TypeScript to reject zip bombs exceeding MAX_XLSX_UNCOMPRESSED_BYTES before ExcelJS load.
 */
export function assertSafeZipArchiveSize(buffer: Buffer): void {
  if (!isZipSignature(buffer) || buffer.length < 22) {
    throw new AppError({
      code: "UNSUPPORTED_FILE_TYPE",
      status: 415,
      title: "Unsupported Media Type",
      detail: "Invalid XLSX file signature.",
    });
  }

  const minOffset = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) {
      const commentLength = buffer.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === buffer.length) {
        eocdOffset = offset;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    throw new AppError({
      code: "UNSUPPORTED_FILE_TYPE",
      status: 415,
      title: "Unsupported Media Type",
      detail: "Invalid or corrupt XLSX archive structure.",
    });
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new AppError({
      code: "FILE_TOO_LARGE",
      status: 413,
      title: "Payload Too Large",
      detail: "XLSX archive exceeds the maximum allowed 50 MB uncompressed payload.",
    });
  }

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new AppError({
      code: "FILE_TOO_LARGE",
      status: 413,
      title: "Payload Too Large",
      detail: "XLSX archive contains too many entries.",
    });
  }

  if (cdOffset + cdSize > eocdOffset) {
    throw new AppError({
      code: "UNSUPPORTED_FILE_TYPE",
      status: 415,
      title: "Unsupported Media Type",
      detail: "Corrupt XLSX central directory bounds.",
    });
  }

  let cursor = cdOffset;
  let totalUncompressedBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > eocdOffset || buffer.readUInt32LE(cursor) !== ZIP_CD_ENTRY_SIGNATURE) {
      throw new AppError({
        code: "UNSUPPORTED_FILE_TYPE",
        status: 415,
        title: "Unsupported Media Type",
        detail: "Invalid XLSX central directory entry.",
      });
    }

    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    if (uncompressedSize === 0xffffffff) {
      throw new AppError({
        code: "FILE_TOO_LARGE",
        status: 413,
        title: "Payload Too Large",
        detail: "XLSX decompressed payload exceeds the maximum allowed 50 MB limit.",
      });
    }

    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new AppError({
        code: "FILE_TOO_LARGE",
        status: 413,
        title: "Payload Too Large",
        detail: "XLSX decompressed payload exceeds the maximum allowed 50 MB limit.",
      });
    }

    const fileNameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    cursor += 46 + fileNameLen + extraLen + commentLen;
  }
}

function hasUnexpectedBinaryNulls(buffer: Buffer): boolean {
  const isUtf16Le = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe;
  const isUtf16Be = buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff;
  if (isUtf16Le || isUtf16Be) {
    return false;
  }
  const sampleEnd = Math.min(buffer.length, 2048);
  for (let i = 0; i < sampleEnd; i += 1) {
    if (buffer[i] === 0x00) {
      return true;
    }
  }
  return false;
}

export function validateImportUpload(input: UploadValidationInput): ValidatedUpload {
  const baseName = path.basename(input.filename.trim());
  if (!baseName) {
    throw validationError("A non-empty filename is required.");
  }

  if (input.buffer.byteLength === 0) {
    throw validationError("Uploaded file is empty.");
  }

  if (input.buffer.byteLength > MAX_IMPORT_FILE_BYTES) {
    throw new AppError({
      code: "FILE_TOO_LARGE",
      status: 413,
      title: "Payload Too Large",
      detail: `File exceeds the maximum allowed upload size of 10 MB (${MAX_IMPORT_FILE_BYTES} bytes).`,
    });
  }

  const ext = path.extname(baseName).toLowerCase();
  const normalizedMime = input.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";

  if (ext === ".csv") {
    if (!ALLOWED_CSV_MIMES.has(normalizedMime)) {
      throw new AppError({
        code: "UNSUPPORTED_FILE_TYPE",
        status: 415,
        title: "Unsupported Media Type",
        detail: `Unsupported file MIME type "${normalizedMime}" for CSV upload.`,
      });
    }
    if (hasUnexpectedBinaryNulls(input.buffer)) {
      throw new AppError({
        code: "UNSUPPORTED_FILE_TYPE",
        status: 415,
        title: "Unsupported Media Type",
        detail: "Unsupported binary content detected inside CSV upload.",
      });
    }
    return { extension: ".csv", safeFilename: baseName };
  }

  if (ext === ".xlsx") {
    const flags = getFeatureFlags();
    if (!flags.brokerXlsxImport) {
      throw new AppError({
        code: "UNSUPPORTED_FILE_TYPE",
        status: 415,
        title: "Unsupported Media Type",
        detail: "XLSX workbook imports are currently disabled by feature flag.",
      });
    }
    if (input.preset !== "XTB" && input.preset !== "CUSTOM_MAPPING") {
      throw new AppError({
        code: "UNSUPPORTED_FILE_TYPE",
        status: 415,
        title: "Unsupported Media Type",
        detail: `Preset ${input.preset} requires a .csv file.`,
      });
    }
    if (!ALLOWED_XLSX_MIMES.has(normalizedMime)) {
      throw new AppError({
        code: "UNSUPPORTED_FILE_TYPE",
        status: 415,
        title: "Unsupported Media Type",
        detail: `Unsupported file MIME type "${normalizedMime}" for XLSX upload.`,
      });
    }
    assertSafeZipArchiveSize(input.buffer);
    return { extension: ".xlsx", safeFilename: baseName };
  }

  throw new AppError({
    code: "UNSUPPORTED_FILE_TYPE",
    status: 415,
    title: "Unsupported Media Type",
    detail: `Unsupported file extension "${ext || "none"}". Only .csv and .xlsx files are permitted.`,
  });
}
