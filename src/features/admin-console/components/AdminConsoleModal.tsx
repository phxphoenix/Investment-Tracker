"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AssetClassSchema, type AssetClass } from "@/contracts/instruments";
import type { AdminInstrumentDto } from "../contracts";

export type AdminModalState =
  | { mode: "closed" }
  | { mode: "split"; instrumentId?: string }
  | { mode: "create-instrument" }
  | { mode: "edit-instrument"; instrument: AdminInstrumentDto };

const ASSET_CLASSES = AssetClassSchema.options;

interface ModalFormProps {
  modal: Exclude<AdminModalState, { mode: "closed" }>;
  instruments: AdminInstrumentDto[];
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSwitchMode: (mode: "split" | "create-instrument") => void;
  onSubmitSplit: (payload: {
    instrumentId: string;
    effectiveDate: string;
    splitRatio: string;
    notes?: string;
  }) => Promise<void>;
  onSubmitCreateInstrument: (payload: {
    isin: string | null;
    ticker: string;
    mic: string;
    name: string;
    assetClass: AssetClass;
    listingCountry: string;
    exposureRegion: string;
    currency: string;
    isActive: boolean;
  }) => Promise<void>;
  onSubmitEditInstrument: (
    instrumentId: string,
    payload: {
      isin: string | null;
      name: string;
      assetClass: AssetClass;
      listingCountry: string;
      exposureRegion: string;
      currency: string;
      isActive: boolean;
    },
  ) => Promise<void>;
}

function AdminConsoleModalInner({
  modal,
  instruments,
  isSubmitting,
  errorMessage,
  onClose,
  onSwitchMode,
  onSubmitSplit,
  onSubmitCreateInstrument,
  onSubmitEditInstrument,
}: ModalFormProps) {
  const firstInputRef = useRef<HTMLSelectElement | HTMLInputElement | null>(null);

  const initialEditInst =
    modal.mode === "edit-instrument" ? modal.instrument : null;

  // Split form state
  const [splitInstrumentId, setSplitInstrumentId] = useState(
    modal.mode === "split"
      ? (modal.instrumentId ?? instruments[0]?.id ?? "")
      : (instruments[0]?.id ?? ""),
  );
  const [splitRatio, setSplitRatio] = useState("4.00000000");
  const [splitDate, setSplitDate] = useState("2026-12-15");
  const [splitNotes, setSplitNotes] = useState("");
  const [splitFieldError, setSplitFieldError] = useState<string | null>(null);

  // Instrument form state
  const [ticker, setTicker] = useState(initialEditInst?.ticker ?? "");
  const [mic, setMic] = useState(initialEditInst?.mic ?? "XNAS");
  const [isin, setIsin] = useState(initialEditInst?.isin ?? "");
  const [name, setName] = useState(initialEditInst?.name ?? "");
  const [assetClass, setAssetClass] = useState<AssetClass>(
    initialEditInst?.assetClass ?? "Stocks",
  );
  const [listingCountry, setListingCountry] = useState(
    initialEditInst?.listingCountry ?? "US",
  );
  const [exposureRegion, setExposureRegion] = useState(
    initialEditInst?.exposureRegion ?? "United States",
  );
  const [currency, setCurrency] = useState(initialEditInst?.currency ?? "USD");
  const [isActive, setIsActive] = useState(initialEditInst?.isActive ?? true);
  const [instFieldError, setInstFieldError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      firstInputRef.current?.focus();
    }, 0);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  const handleSplitSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!splitInstrumentId) {
      setSplitFieldError("Select a global instrument.");
      return;
    }
    if (!/^\d+(\.\d{1,12})?$/.test(splitRatio.trim()) || Number(splitRatio) <= 0) {
      setSplitFieldError("Split ratio must be a positive decimal (e.g. 4.00000000).");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(splitDate.trim())) {
      setSplitFieldError("Effective date must use YYYY-MM-DD format.");
      return;
    }
    setSplitFieldError(null);
    await onSubmitSplit({
      instrumentId: splitInstrumentId,
      effectiveDate: splitDate.trim(),
      splitRatio: splitRatio.trim(),
      notes: splitNotes.trim() || undefined,
    });
  };

  const handleInstrumentSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (
      !name.trim() ||
      !listingCountry.trim() ||
      !exposureRegion.trim() ||
      !/^[A-Za-z]{3}$/.test(currency.trim())
    ) {
      setInstFieldError(
        "Name, listing country, exposure region, and 3-letter currency are required.",
      );
      return;
    }
    if (modal.mode === "create-instrument" && (!ticker.trim() || !mic.trim())) {
      setInstFieldError("Ticker and MIC are required for new global instruments.");
      return;
    }
    setInstFieldError(null);

    if (modal.mode === "create-instrument") {
      await onSubmitCreateInstrument({
        isin: isin.trim() ? isin.trim().toUpperCase() : null,
        ticker: ticker.trim().toUpperCase(),
        mic: mic.trim().toUpperCase(),
        name: name.trim(),
        assetClass,
        listingCountry: listingCountry.trim().toUpperCase(),
        exposureRegion: exposureRegion.trim(),
        currency: currency.trim().toUpperCase(),
        isActive,
      });
    } else if (modal.mode === "edit-instrument") {
      await onSubmitEditInstrument(modal.instrument.id, {
        isin: isin.trim() ? isin.trim().toUpperCase() : null,
        name: name.trim(),
        assetClass,
        listingCountry: listingCountry.trim().toUpperCase(),
        exposureRegion: exposureRegion.trim(),
        currency: currency.trim().toUpperCase(),
        isActive,
      });
    }
  };

  const titleText =
    modal.mode === "split"
      ? "Publish Global Corporate Action (SPLIT)"
      : modal.mode === "create-instrument"
        ? "Add Global Instrument"
        : `Edit Global Instrument (${modal.instrument.ticker})`;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-modal-title"
      aria-describedby="admin-modal-desc"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-lg rounded-[var(--ui-radius-lg)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-6 shadow-[var(--ui-shadow-lg)]">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 id="admin-modal-title" className="m-0 text-lg font-bold text-[var(--ui-text)]">
              {titleText}
            </h2>
            <p id="admin-modal-desc" className="mt-1 mb-0 text-sm text-[var(--ui-text-muted)]">
              Updates shared catalog metadata and appends an immutable{" "}
              <code>admin_audit_logs</code> entry.
            </p>
          </div>
          <button
            type="button"
            className="ui-btn"
            aria-label="Close modal"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        {modal.mode !== "edit-instrument" ? (
          <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Catalog action type">
            <button
              type="button"
              className={`ui-btn ${modal.mode === "split" ? "ui-btn-primary" : ""}`}
              onClick={() => onSwitchMode("split")}
            >
              Global Split (SPLIT)
            </button>
            <button
              type="button"
              className={`ui-btn ${modal.mode === "create-instrument" ? "ui-btn-primary" : ""}`}
              onClick={() => onSwitchMode("create-instrument")}
            >
              New Global Instrument
            </button>
          </div>
        ) : null}

        {errorMessage ? (
          <div
            className="mb-4 rounded-[var(--ui-radius-sm)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-3 text-sm font-semibold text-[var(--ui-danger)]"
            role="alert"
          >
            {errorMessage}
          </div>
        ) : null}

        {modal.mode === "split" ? (
          <form onSubmit={(e) => void handleSplitSubmit(e)} noValidate>
            <div className="mb-3">
              <label htmlFor="split-instrument" className="mb-1 block text-sm font-semibold">
                Global Instrument
              </label>
              <select
                id="split-instrument"
                ref={(el) => {
                  firstInputRef.current = el;
                }}
                className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                value={splitInstrumentId}
                onChange={(e) => setSplitInstrumentId(e.target.value)}
              >
                {instruments.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.ticker} ({inst.isin ?? "No ISIN"} · {inst.mic})
                  </option>
                ))}
              </select>
            </div>
            <div className="mb-3">
              <label htmlFor="split-ratio" className="mb-1 block text-sm font-semibold">
                Split Ratio (e.g., 4.00000000 for 4:1)
              </label>
              <input
                id="split-ratio"
                type="text"
                inputMode="decimal"
                className="ui-tabular min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                value={splitRatio}
                onChange={(e) => setSplitRatio(e.target.value)}
                aria-invalid={Boolean(splitFieldError)}
                aria-describedby={splitFieldError ? "split-form-error" : undefined}
              />
            </div>
            <div className="mb-3">
              <label htmlFor="split-date" className="mb-1 block text-sm font-semibold">
                Effective Date
              </label>
              <input
                id="split-date"
                type="date"
                className="ui-tabular min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                value={splitDate}
                onChange={(e) => setSplitDate(e.target.value)}
              />
            </div>
            <div className="mb-3">
              <label htmlFor="split-notes" className="mb-1 block text-sm font-semibold">
                Notes (Optional)
              </label>
              <input
                id="split-notes"
                type="text"
                maxLength={500}
                className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                value={splitNotes}
                onChange={(e) => setSplitNotes(e.target.value)}
                placeholder="e.g., 4:1 forward split effective market open"
              />
            </div>
            {splitFieldError ? (
              <p id="split-form-error" className="mt-1 mb-2 text-sm font-semibold text-[var(--ui-danger)]">
                {splitFieldError}
              </p>
            ) : null}
            <div className="mt-5 flex flex-wrap justify-end gap-3">
              <button type="button" className="ui-btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="ui-btn ui-btn-primary" disabled={isSubmitting}>
                {isSubmitting ? "Publishing..." : "Publish & Audit Log"}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={(e) => void handleInstrumentSubmit(e)} noValidate>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="inst-ticker" className="mb-1 block text-sm font-semibold">
                  Ticker
                </label>
                <input
                  id="inst-ticker"
                  ref={(el) => {
                    firstInputRef.current = el;
                  }}
                  type="text"
                  disabled={modal.mode === "edit-instrument"}
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base disabled:bg-[var(--ui-surface-muted)]"
                  value={ticker}
                  onChange={(e) => setTicker(e.target.value)}
                  placeholder="NVDA"
                />
              </div>
              <div>
                <label htmlFor="inst-mic" className="mb-1 block text-sm font-semibold">
                  MIC / Exchange
                </label>
                <input
                  id="inst-mic"
                  type="text"
                  disabled={modal.mode === "edit-instrument"}
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base disabled:bg-[var(--ui-surface-muted)]"
                  value={mic}
                  onChange={(e) => setMic(e.target.value)}
                  placeholder="XNAS"
                />
              </div>
            </div>
            <div className="mt-3">
              <label htmlFor="inst-name" className="mb-1 block text-sm font-semibold">
                Instrument Name
              </label>
              <input
                id="inst-name"
                type="text"
                className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="NVIDIA Corporation"
              />
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="inst-isin" className="mb-1 block text-sm font-semibold">
                  ISIN (Optional)
                </label>
                <input
                  id="inst-isin"
                  type="text"
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                  value={isin}
                  onChange={(e) => setIsin(e.target.value)}
                  placeholder="US67066G1040"
                />
              </div>
              <div>
                <label htmlFor="inst-asset-class" className="mb-1 block text-sm font-semibold">
                  Asset Class
                </label>
                <select
                  id="inst-asset-class"
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                  value={assetClass}
                  onChange={(e) => setAssetClass(e.target.value as AssetClass)}
                >
                  {ASSET_CLASSES.map((cls) => (
                    <option key={cls} value={cls}>
                      {cls}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="inst-country" className="mb-1 block text-sm font-semibold">
                  Listing Country
                </label>
                <input
                  id="inst-country"
                  type="text"
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                  value={listingCountry}
                  onChange={(e) => setListingCountry(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="inst-region" className="mb-1 block text-sm font-semibold">
                  Exposure Region
                </label>
                <input
                  id="inst-region"
                  type="text"
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                  value={exposureRegion}
                  onChange={(e) => setExposureRegion(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="inst-currency" className="mb-1 block text-sm font-semibold">
                  Currency
                </label>
                <input
                  id="inst-currency"
                  type="text"
                  maxLength={3}
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value.toUpperCase())}
                />
              </div>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <input
                id="inst-active"
                type="checkbox"
                className="h-5 w-5"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
              />
              <label htmlFor="inst-active" className="text-sm font-semibold">
                Active in Global Dictionary &amp; Market Sync
              </label>
            </div>
            {instFieldError ? (
              <p className="mt-2 mb-0 text-sm font-semibold text-[var(--ui-danger)]" role="alert">
                {instFieldError}
              </p>
            ) : null}
            <div className="mt-5 flex flex-wrap justify-end gap-3">
              <button type="button" className="ui-btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="ui-btn ui-btn-primary" disabled={isSubmitting}>
                {isSubmitting
                  ? "Saving..."
                  : modal.mode === "create-instrument"
                    ? "Create & Audit Log"
                    : "Save Changes & Audit Log"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export function AdminConsoleModal(
  props: Omit<ModalFormProps, "modal"> & { modal: AdminModalState },
) {
  if (props.modal.mode === "closed") {
    return null;
  }
  const modalKey =
    props.modal.mode === "edit-instrument"
      ? `edit-${props.modal.instrument.id}`
      : props.modal.mode === "split"
        ? `split-${props.modal.instrumentId ?? "default"}`
        : props.modal.mode;

  return <AdminConsoleModalInner key={modalKey} {...props} modal={props.modal} />;
}
