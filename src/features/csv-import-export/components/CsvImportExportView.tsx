"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  ImportCommitResponseDto,
  ImportPreset,
  ImportPreviewResponseDto,
  ImportPreviewRowDto,
} from "@/contracts/import-export";
import { AppShell, type ImpersonationBannerInfo } from "@/components/AppShell";

const PRESET_OPTIONS: Array<{
  value: ImportPreset;
  label: string;
  hint: string;
}> = [
  {
    value: "UNIVERSAL_CSV",
    label: "Universal CSV",
    hint: "Vestra Ledger backup CSV (all 6 transaction types + lossless OWASP unescaping)",
  },
  {
    value: "XTB",
    label: "XTB (.xlsx / .csv)",
    hint: "XTB Open/Closed Positions & Cash Operation History (.xlsx via ExcelJS or .csv)",
  },
  {
    value: "MBANK",
    label: "mBank eMakler (.csv)",
    hint: "mBank eMakler Polish/English CSV (semicolon or comma, decimal comma supported)",
  },
  {
    value: "CUSTOM_MAPPING",
    label: "Custom Mapping",
    hint: "Map arbitrary CSV or XLSX column headers interactively to canonical ledger fields",
  },
];

const MAPPABLE_FIELDS: Array<{
  key: string;
  label: string;
  required: boolean;
}> = [
  { key: "executedAt", label: "executedAt", required: true },
  { key: "ticker", label: "ticker / ISIN", required: true },
  { key: "type", label: "type (BUY/SELL/...)", required: true },
  { key: "quantity", label: "quantity", required: true },
  { key: "unitPrice", label: "unitPrice", required: true },
  { key: "currency", label: "currency", required: true },
  { key: "accountName", label: "accountName", required: false },
  { key: "fee", label: "fee", required: false },
];

export interface CsvImportExportViewProps {
  impersonation?: ImpersonationBannerInfo | null;
  adminConsentRequired?: boolean;
}

function formatShortHash(hash: string): string {
  if (hash.length <= 14) return hash;
  return `sha256:${hash.slice(0, 6)}...${hash.slice(-6)}`;
}

function formatTimestampCompact(iso: string): string {
  if (!iso) return "—";
  return iso.replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
}

function extractProblemMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const rec = body as { detail?: unknown; message?: unknown; code?: unknown };
    const detail = typeof rec.detail === "string" ? rec.detail : typeof rec.message === "string" ? rec.message : null;
    const code = typeof rec.code === "string" ? rec.code : null;
    if (detail && code) return `${code}: ${detail}`;
    if (detail) return detail;
  }
  return fallback;
}

export function CsvImportExportView({
  impersonation = null,
  adminConsentRequired = false,
}: CsvImportExportViewProps) {
  const [preset, setPreset] = useState<ImportPreset>("XTB");
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [accountOverride, setAccountOverride] = useState("");
  const [customMapping, setCustomMapping] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ImportPreviewResponseDto | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const commitTriggerRef = useRef<HTMLButtonElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);
  const modalTitleId = useId();
  const modalDescId = useId();

  const validNewRows = useMemo<ImportPreviewRowDto[]>(
    () =>
      (preview?.rows ?? []).filter(
        (r) =>
          r.status === "NEW" &&
          Boolean(r.instrumentId) &&
          Boolean(r.resolvedFxRateToPln) &&
          Boolean(r.resolvedFxSource),
      ),
    [preview],
  );

  const errorLineNumbers = useMemo(
    () =>
      (preview?.rows ?? [])
        .filter((r) => r.status === "ERROR")
        .map((r) => r.lineNumber),
    [preview],
  );

  const targetAccountsSummary = useMemo(() => {
    const names = [...new Set(validNewRows.map((r) => r.accountName))];
    return names.length > 0 ? names.join(", ") : preset;
  }, [validNewRows, preset]);

  const closeModal = useCallback(() => {
    setIsModalOpen(false);
    commitTriggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!isModalOpen) return;
    confirmButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeModal();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isModalOpen, closeModal]);

  const runPreview = useCallback(
    async (
      fileToUpload: File,
      nextPreset: ImportPreset,
      mappingToUse: Record<string, string>,
      acctOverride: string,
    ) => {
      if (adminConsentRequired) return;
      setIsLoading(true);
      setErrorMessage(null);
      setNoticeMessage(null);

      try {
        const form = new FormData();
        form.set("preset", nextPreset);
        form.set("file", fileToUpload);
        if (acctOverride.trim()) {
          form.set("accountName", acctOverride.trim());
        }
        const cleanedMapping: Record<string, string> = {};
        for (const [k, v] of Object.entries(mappingToUse)) {
          if (v.trim()) cleanedMapping[k] = v.trim();
        }
        if (Object.keys(cleanedMapping).length > 0) {
          form.set("customMapping", JSON.stringify(cleanedMapping));
        }

        const response = await fetch("/api/import/preview", {
          method: "POST",
          body: form,
        });
        const payload = (await response.json().catch(() => null)) as unknown;

        if (!response.ok) {
          setErrorMessage(
            extractProblemMessage(
              payload,
              `Import preview failed (HTTP ${response.status}).`,
            ),
          );
          setPreview(null);
          return;
        }

        const data = payload as ImportPreviewResponseDto;
        setPreview(data);
        setActiveStep(nextPreset === "CUSTOM_MAPPING" && data.summary.errorCount > 0 ? 2 : 3);
      } catch {
        setErrorMessage("Network error while running dry-run import preview.");
      } finally {
        setIsLoading(false);
      }
    },
    [adminConsentRequired],
  );

  const handleFileSelected = async (file: File | null) => {
    if (!file) return;
    setSelectedFile(file);
    await runPreview(file, preset, customMapping, accountOverride);
  };

  const handlePresetChange = async (nextPreset: ImportPreset) => {
    setPreset(nextPreset);
    if (selectedFile) {
      await runPreview(selectedFile, nextPreset, customMapping, accountOverride);
    }
  };

  const handleCommit = async () => {
    if (!preview || validNewRows.length === 0 || isCommitting) return;
    setIsCommitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch("/api/import/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preset: preview.preset,
          filename: preview.filename,
          rows: validNewRows.map((row) => ({
            lineNumber: row.lineNumber,
            accountName: row.accountName,
            executedAt: row.executedAt,
            type: row.type,
            instrumentId: row.instrumentId!,
            quantity: row.quantity,
            unitPrice: row.unitPrice,
            currency: row.currency,
            fxRateToPln: row.resolvedFxRateToPln!,
            fxSource: row.resolvedFxSource!,
            fee: row.fee,
            ...(row.splitRatio ? { splitRatio: row.splitRatio } : {}),
            ...(row.notes !== undefined ? { notes: row.notes } : {}),
            dedupHash: row.dedupHash,
          })),
        }),
      });

      const payload = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) {
        setIsModalOpen(false);
        setErrorMessage(
          extractProblemMessage(
            payload,
            `Atomic import commit failed (HTTP ${response.status}).`,
          ),
        );
        return;
      }

      const result = payload as ImportCommitResponseDto;
      setIsModalOpen(false);
      setNoticeMessage(
        `Atomic import committed: ${result.insertedRows} new ${
          result.insertedRows === 1 ? "transaction" : "transactions"
        } inserted, ${result.duplicateRows} ${
          result.duplicateRows === 1 ? "duplicate" : "duplicates"
        } skipped.`,
      );
      setPreview((prev) =>
        prev
          ? {
              ...prev,
              summary: {
                ...prev.summary,
                newCount: 0,
                duplicateCount: prev.summary.duplicateCount + result.insertedRows,
              },
              rows: prev.rows.map((r) =>
                r.status === "NEW" ? { ...r, status: "DUPLICATE" } : r,
              ),
            }
          : null,
      );
    } catch {
      setIsModalOpen(false);
      setErrorMessage("Network error while committing import batch.");
    } finally {
      setIsCommitting(false);
    }
  };

  const handleExportCsv = async () => {
    if (adminConsentRequired || isExporting) return;
    setIsExporting(true);
    setErrorMessage(null);

    try {
      const response = await fetch("/api/export/csv", { method: "GET" });
      if (!response.ok) {
        const errBody = (await response.json().catch(() => null)) as unknown;
        setErrorMessage(
          extractProblemMessage(errBody, `CSV export failed (HTTP ${response.status}).`),
        );
        return;
      }

      const csvBlob = await response.blob();
      const dateStamp = new Date().toISOString().slice(0, 10);
      const filename = `vestra-universal-export-${dateStamp}.csv`;

      const objectUrl = URL.createObjectURL(csvBlob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);

      setNoticeMessage(
        `Generated ${filename} (OWASP formula-neutralized, UTF-8).`,
      );
    } catch {
      setErrorMessage("Network error while exporting Universal CSV.");
    } finally {
      setIsExporting(false);
    }
  };

  const commitButtonLabel = `Commit ${validNewRows.length} Valid ${
    validNewRows.length === 1 ? "Row" : "Rows"
  }`;

  return (
    <AppShell
      title="CSV / XLSX Import Wizard & Universal Export"
      eyebrow="Vestra Ledger · SHA-256 Deduplication & OWASP CSV Safety"
      showPrivacyToggle={false}
      impersonation={impersonation}
      headerActions={
        <>
          <button
            type="button"
            className="ui-btn"
            disabled={adminConsentRequired || isExporting}
            onClick={handleExportCsv}
          >
            {isExporting ? "Exporting..." : "Export Universal CSV (OWASP Safe)"}
          </button>
          <button
            ref={commitTriggerRef}
            type="button"
            className="ui-btn ui-btn-primary"
            disabled={adminConsentRequired || validNewRows.length === 0 || isLoading}
            aria-haspopup="dialog"
            onClick={() => setIsModalOpen(true)}
          >
            {commitButtonLabel}
          </button>
        </>
      }
    >
      {adminConsentRequired ? (
        <section
          role="alert"
          className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-4 text-[var(--ui-danger)]"
        >
          <h2 className="m-0 text-base font-bold">
            403 ADMIN_CONSENT_REQUIRED — Portfolio Import/Export Restricted
          </h2>
          <p className="mt-1 mb-0 text-sm">
            Administrators have zero default read/write access to user portfolios. Start a
            consent-based support session from the Admin Console to inspect a tenant workspace.
          </p>
        </section>
      ) : null}

      {errorMessage ? (
        <section
          role="alert"
          className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-4 text-[var(--ui-danger)]"
        >
          <h2 className="m-0 text-base font-bold">Import / Export Error</h2>
          <p className="mt-1 mb-0 text-sm">{errorMessage}</p>
        </section>
      ) : null}

      {preview && preview.summary.errorCount > 0 ? (
        <section
          role="alert"
          className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-4 text-[var(--ui-danger)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-base font-bold">
                Dry-Run Validation Detected {preview.summary.errorCount} Corrupted{" "}
                {preview.summary.errorCount === 1 ? "Row" : "Rows"} (AC-15)
              </h2>
              <p className="mt-1 mb-0 text-sm">
                Lines {errorLineNumbers.join(", ")} in{" "}
                <code className="font-mono">{preview.filename}</code> failed validation
                and cannot be committed silently. Review highlighted rows below.
              </p>
            </div>
            {validNewRows.length > 0 ? (
              <button
                type="button"
                className="ui-btn"
                onClick={() => setIsModalOpen(true)}
              >
                Exclude Invalid Rows
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      <div
        id="export-notice"
        role="status"
        aria-live="polite"
        className="mb-5 rounded-[var(--ui-radius-md)] border border-[#93c5fd] bg-[var(--ui-primary-tint)] px-4 py-3 text-sm text-[#1e3a8a]"
      >
        {noticeMessage ? (
          <strong>{noticeMessage}</strong>
        ) : (
          <>
            <strong>OWASP Formula Injection Protection Active (AC-16):</strong> Exported
            CSV cells starting with <code className="font-mono">=</code>,{" "}
            <code className="font-mono">+</code>, <code className="font-mono">-</code>,{" "}
            <code className="font-mono">@</code>, <code className="font-mono">\t</code>,
            or <code className="font-mono">\r</code> are safely escaped for
            Excel/LibreOffice and restored losslessly on Universal CSV re-import (AC-12).
          </>
        )}
      </div>

      {/* 3-Step Indicators */}
      <div
        className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3"
        role="group"
        aria-label="Import wizard steps"
      >
        {(
          [
            { step: 1, label: "1. Upload & Broker Preset" },
            { step: 2, label: "2. Column Mapper" },
            { step: 3, label: "3. Dry-Run Preview & Dedup" },
          ] as const
        ).map((item) => (
          <button
            key={item.step}
            type="button"
            aria-current={activeStep === item.step ? "step" : undefined}
            onClick={() => setActiveStep(item.step)}
            className={`min-h-[44px] cursor-pointer rounded-[var(--ui-radius-sm)] border px-3 py-2.5 text-left text-sm ${
              activeStep === item.step
                ? "border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] font-bold text-[var(--ui-primary)]"
                : "border-[var(--ui-border)] bg-[var(--ui-surface)] text-[var(--ui-text)]"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {isLoading ? (
        <section
          className="ui-card mb-5"
          aria-busy="true"
          aria-label="Parsing uploaded statement"
        >
          <p className="mt-0 mb-4 text-sm font-semibold text-[var(--ui-text-muted)]">
            Parsing statement, computing SHA-256 deduplication hashes, and resolving NBP
            FX rates...
          </p>
          <div className="mb-3 h-4 w-5/12 rounded bg-slate-200 motion-safe:animate-pulse" />
          <div className="mb-3 h-4 w-full rounded bg-slate-200 motion-safe:animate-pulse" />
          <div className="mb-3 h-4 w-11/12 rounded bg-slate-200 motion-safe:animate-pulse" />
          <div className="h-4 w-3/4 rounded bg-slate-200 motion-safe:animate-pulse" />
        </section>
      ) : null}

      {/* Step 1: Upload Dropzone & Broker Presets */}
      <article className="ui-card mb-5" id="wizard-step-1">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
            Step 1: Broker Preset &amp; File Upload (Max 10 MB)
          </h2>
          {selectedFile ? (
            <span className="text-xs text-[var(--ui-text-muted)]">
              Loaded: <code className="font-mono">{selectedFile.name}</code> (
              {Math.max(1, Math.round(selectedFile.size / 1024))} KB)
            </span>
          ) : null}
        </div>

        <div
          className="mb-4 flex flex-wrap gap-2"
          role="group"
          aria-label="Broker parser presets"
        >
          {PRESET_OPTIONS.map((opt) => {
            const selected = preset === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={selected}
                disabled={adminConsentRequired}
                onClick={() => handlePresetChange(opt.value)}
                className={`ui-btn ${
                  selected
                    ? "border-[var(--ui-primary)] bg-[var(--ui-primary)] text-[var(--ui-primary-fg)]"
                    : ""
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <p className="mt-0 mb-4 text-xs text-[var(--ui-text-muted)]">
          {PRESET_OPTIONS.find((p) => p.value === preset)?.hint}
        </p>

        <div className="mb-4 max-w-sm">
          <label
            htmlFor="target-account-override"
            className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
          >
            Target Logical Account Override (Optional)
          </label>
          <input
            id="target-account-override"
            type="text"
            value={accountOverride}
            onChange={(e) => setAccountOverride(e.target.value)}
            placeholder="Leave blank to use file or preset default"
            disabled={adminConsentRequired}
            className="min-h-[44px] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
          />
        </div>

        <div
          className="rounded-[var(--ui-radius-md)] border-2 border-dashed border-[var(--ui-border-strong)] bg-[var(--ui-surface-muted)] p-6 text-center"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const dropped = e.dataTransfer.files?.[0] ?? null;
            void handleFileSelected(dropped);
          }}
        >
          <p className="mt-0 mb-3 text-sm text-[var(--ui-text)]">
            <strong>Drop `.csv` or `.xlsx` file here</strong> (Parsed strictly as data with
            zero macro/formula execution)
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <label
              htmlFor="import-file-input"
              className="ui-btn cursor-pointer"
            >
              Browse File
              <input
                ref={fileInputRef}
                id="import-file-input"
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                aria-label="Upload CSV or XLSX file"
                disabled={adminConsentRequired}
                onChange={(e) => {
                  const file = e.target.files?.[0] ?? null;
                  void handleFileSelected(file);
                }}
                className="sr-only"
              />
            </label>
            <button
              type="button"
              className="ui-btn"
              disabled={!selectedFile || isLoading || adminConsentRequired}
              onClick={() => {
                if (selectedFile) {
                  void runPreview(selectedFile, preset, customMapping, accountOverride);
                }
              }}
            >
              Re-Run Preview
            </button>
          </div>
        </div>
      </article>

      {/* Step 2: Interactive Column Mapper */}
      <article className="ui-card mb-5" id="wizard-step-2">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
            Step 2: Interactive Column Mapping
          </h2>
          <span className="text-xs text-[var(--ui-text-muted)]">
            Preset: {preset}
            {preview?.detectedHeaders.length
              ? ` · ${preview.detectedHeaders.length} detected headers`
              : ""}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {MAPPABLE_FIELDS.map((field) => {
            const selectId = `map-${field.key}`;
            const options = preview?.detectedHeaders ?? [];
            return (
              <div key={field.key}>
                <label
                  htmlFor={selectId}
                  className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                >
                  Source Column &rarr; <code className="font-mono">{field.label}</code>
                </label>
                <select
                  id={selectId}
                  value={customMapping[field.key] ?? ""}
                  disabled={adminConsentRequired}
                  onChange={(e) =>
                    setCustomMapping((prev) => ({
                      ...prev,
                      [field.key]: e.target.value,
                    }))
                  }
                  className="min-h-[44px] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                >
                  <option value="">Auto-detect ({field.key})</option>
                  {options.map((hdr) => (
                    <option key={hdr} value={hdr}>
                      {hdr}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </article>

      {/* Empty Onboarding State or Step 3 Dry-Run Preview */}
      {!preview && !isLoading ? (
        <section
          id="state-empty"
          className="ui-card py-10 text-center"
          aria-labelledby="empty-heading"
        >
          <h2 id="empty-heading" className="m-0 mb-2 text-xl font-bold text-[var(--ui-text)]">
            Upload a Broker Statement or Universal CSV Backup
          </h2>
          <p className="mx-auto mb-0 max-w-lg text-sm text-[var(--ui-text-muted)]">
            Select a preset (<code className="font-mono">Universal CSV</code>,{" "}
            <code className="font-mono">XTB .xlsx/.csv</code>, or{" "}
            <code className="font-mono">mBank .csv</code>), optionally customize column
            mappings, and inspect dry-run SHA-256 deduplication before committing to your
            ledger.
          </p>
        </section>
      ) : null}

      {preview ? (
        <>
          <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <article className="ui-card">
              <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
                Valid New Rows
              </p>
              <p className="ui-tabular mt-1 mb-0 text-2xl font-bold text-[var(--ui-success)]">
                {preview.summary.newCount}
              </p>
            </article>
            <article className="ui-card">
              <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
                Duplicates Skipped (SHA-256)
              </p>
              <p className="ui-tabular mt-1 mb-0 text-2xl font-bold text-[var(--ui-warning)]">
                {preview.summary.duplicateCount}
              </p>
            </article>
            <article className="ui-card">
              <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
                Validation Errors
              </p>
              <p className="ui-tabular mt-1 mb-0 text-2xl font-bold text-[var(--ui-danger)]">
                {preview.summary.errorCount}
              </p>
            </article>
          </div>

          <article className="ui-card" id="wizard-step-3">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
                Step 3: Dry-Run Preview &amp; Deduplication Report
              </h2>
              <span className="text-xs text-[var(--ui-text-muted)]">
                {preview.summary.totalRows} rows parsed from{" "}
                <code className="font-mono">{preview.filename}</code>
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-[var(--ui-surface-muted)] text-xs font-semibold text-[var(--ui-text-muted)]">
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Line
                    </th>
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Status
                    </th>
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Executed At
                    </th>
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Account
                    </th>
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Type
                    </th>
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Ticker
                    </th>
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Quantity
                    </th>
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Price / Currency
                    </th>
                    <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                      Details / Hash
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr
                      key={`${row.lineNumber}-${row.dedupHash}`}
                      className="border-b border-[var(--ui-border)] text-sm"
                    >
                      <td className="ui-tabular p-3">{row.lineNumber}</td>
                      <td className="p-3">
                        {row.status === "NEW" ? (
                          <span className="inline-block rounded-full bg-[var(--ui-success-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-success)]">
                            VALID_NEW
                          </span>
                        ) : row.status === "DUPLICATE" ? (
                          <span className="inline-block rounded-full bg-[var(--ui-warning-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-warning)]">
                            DUPLICATE_SKIPPED
                          </span>
                        ) : (
                          <span className="inline-block rounded-full bg-[var(--ui-danger-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-danger)]">
                            ROW_ERROR
                          </span>
                        )}
                      </td>
                      <td className="ui-tabular whitespace-nowrap p-3">
                        {formatTimestampCompact(row.executedAt)}
                      </td>
                      <td className="p-3">{row.accountName}</td>
                      <td className="p-3">{row.type}</td>
                      <td className="p-3">
                        <strong>{row.ticker}</strong>
                      </td>
                      <td className="ui-tabular p-3">{row.quantity}</td>
                      <td className="ui-tabular whitespace-nowrap p-3">
                        {row.unitPrice} {row.currency}
                      </td>
                      <td className="p-3">
                        {row.status === "ERROR" ? (
                          <span className="text-[var(--ui-danger)]">
                            {row.errorMessage}
                          </span>
                        ) : (
                          <code className="font-mono text-xs text-[var(--ui-text-muted)]">
                            {formatShortHash(row.dedupHash)}
                          </code>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </article>
        </>
      ) : null}

      {/* Atomic Import Confirmation Modal */}
      {isModalOpen && preview ? (
        <div
          id="commit-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby={modalTitleId}
          aria-describedby={modalDescId}
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 p-4"
        >
          <div className="w-full max-w-lg rounded-[var(--ui-radius-lg)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-6 shadow-[var(--ui-shadow-lg)]">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 id={modalTitleId} className="m-0 text-lg font-bold text-[var(--ui-text)]">
                  Confirm Atomic Ledger Import
                </h2>
                <p id={modalDescId} className="mt-1 mb-0 text-sm text-[var(--ui-text-muted)]">
                  Valid new entries commit in a single PostgreSQL transaction with{" "}
                  <code className="font-mono">
                    ON CONFLICT (user_id, dedup_hash) DO NOTHING
                  </code>
                  .
                </p>
              </div>
              <button
                type="button"
                className="ui-btn"
                aria-label="Close import confirmation"
                onClick={closeModal}
              >
                Close
              </button>
            </div>

            <ul className="my-4 space-y-1.5 pl-5 text-sm text-[var(--ui-text)]">
              <li>
                <strong>Target Logical Account(s):</strong>{" "}
                <code className="font-mono">{targetAccountsSummary}</code>
              </li>
              <li>
                <strong>New Rows to Insert:</strong>{" "}
                <span className="ui-tabular">{validNewRows.length}</span>
              </li>
              <li>
                <strong>Duplicate Hashes Skipped:</strong>{" "}
                <span className="ui-tabular">{preview.summary.duplicateCount}</span>
              </li>
              <li>
                <strong>Corrupted Rows Excluded:</strong>{" "}
                <span className="ui-tabular">{preview.summary.errorCount}</span>
                {errorLineNumbers.length > 0
                  ? ` (Lines ${errorLineNumbers.join(", ")})`
                  : ""}
              </li>
            </ul>

            <div className="mt-5 flex flex-wrap justify-end gap-3">
              <button type="button" className="ui-btn" onClick={closeModal}>
                Abort Import
              </button>
              <button
                ref={confirmButtonRef}
                type="button"
                disabled={isCommitting || validNewRows.length === 0}
                className="ui-btn ui-btn-primary"
                onClick={handleCommit}
              >
                {isCommitting ? "Committing..." : commitButtonLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}
