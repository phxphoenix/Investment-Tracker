"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { BrokerAccountDto } from "@/contracts/accounts";
import type {
  FxResolutionSource,
  FxResolveResponseDto,
  TransactionDto,
  TransactionType,
} from "@/contracts/transactions";
import {
  datetimeLocalToIsoUtc,
  toDatetimeLocalValue,
} from "./formatters";
import type { LedgerInstrumentOption } from "./TransactionLedgerView";

export interface TransactionModalProps {
  editingTransaction: TransactionDto | null;
  accounts: BrokerAccountDto[];
  instruments: LedgerInstrumentOption[];
  heldQuantities: Record<string, string>;
  defaultAccountId: string | null;
  onClose: () => void;
  onSaved: (tx: TransactionDto, isEdit: boolean) => void;
  onErrorBanner: (message: string) => void;
}

const DEFAULT_EXECUTED_LOCAL = "2026-12-06T18:15";

export function TransactionModal({
  editingTransaction,
  accounts,
  instruments,
  heldQuantities,
  defaultAccountId,
  onClose,
  onSaved,
  onErrorBanner,
}: TransactionModalProps) {
  const initialAccountId = editingTransaction
    ? editingTransaction.accountId
    : defaultAccountId && defaultAccountId !== "ALL"
      ? defaultAccountId
      : (accounts[0]?.id ?? "");

  const initialInstrumentId =
    editingTransaction?.instrumentId ?? instruments[0]?.id ?? "";

  const initialInst =
    instruments.find((i) => i.id === initialInstrumentId) ?? instruments[0];

  const [accountId, setAccountId] = useState(initialAccountId);
  const [type, setType] = useState<TransactionType>(
    editingTransaction?.type ?? "BUY",
  );
  const [instrumentId, setInstrumentId] = useState(initialInstrumentId);
  const [executedLocal, setExecutedLocal] = useState(
    editingTransaction
      ? toDatetimeLocalValue(editingTransaction.executedAt)
      : DEFAULT_EXECUTED_LOCAL,
  );
  const [quantity, setQuantity] = useState(
    editingTransaction?.quantity ?? "1.00000000",
  );
  const [unitPrice, setUnitPrice] = useState(
    editingTransaction?.unitPrice ?? "100.00",
  );
  const [fxRate, setFxRate] = useState(
    editingTransaction?.fxRateToPln ??
      (initialInst?.currency === "PLN" ? "1.00000000" : ""),
  );
  const [fxSource, setFxSource] = useState<FxResolutionSource>(
    editingTransaction?.fxSource ??
      (initialInst?.currency === "PLN" ? "IDENTITY_PLN" : "MANUAL"),
  );
  const [fxCarryForwardInfo, setFxCarryForwardInfo] =
    useState<FxResolveResponseDto | null>(null);
  const [fxResolving, setFxResolving] = useState(false);
  const [fee, setFee] = useState(editingTransaction?.fee ?? "0.00");
  const [splitRatio, setSplitRatio] = useState(
    editingTransaction?.splitRatio ?? "4.00000000",
  );
  const [notes, setNotes] = useState(editingTransaction?.notes ?? "");

  const [formError, setFormError] = useState<string | null>(null);
  const [qtyError, setQtyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const qtyInputRef = useRef<HTMLInputElement | null>(null);

  const selectedInstrument =
    instruments.find((inst) => inst.id === instrumentId) ?? instruments[0];
  const activeCurrency = selectedInstrument?.currency ?? "PLN";

  const resolveFx = useCallback(
    async (currency: string, dateLocal: string) => {
      const normalized = currency.trim().toUpperCase();
      if (normalized === "PLN") {
        setFxRate("1.00000000");
        setFxSource("IDENTITY_PLN");
        setFxCarryForwardInfo(null);
        return;
      }

      const datePart = dateLocal.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
        return;
      }

      setFxResolving(true);
      try {
        const res = await fetch(
          `/api/fx/resolve?currency=${encodeURIComponent(normalized)}&date=${encodeURIComponent(datePart)}`,
          { method: "GET" },
        );
        if (!res.ok) {
          setFxCarryForwardInfo(null);
          return;
        }
        const data = (await res.json()) as FxResolveResponseDto;
        setFxRate(data.rateToPln);
        setFxSource(data.source);
        setFxCarryForwardInfo(data);
      } catch {
        // Keep manual FX editable when offline
      } finally {
        setFxResolving(false);
      }
    },
    [],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      qtyInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (editingTransaction || !initialInst || initialInst.currency === "PLN") {
      return;
    }
    let cancelled = false;
    const datePart = DEFAULT_EXECUTED_LOCAL.slice(0, 10);
    void fetch(
      `/api/fx/resolve?currency=${encodeURIComponent(initialInst.currency)}&date=${encodeURIComponent(datePart)}`,
      { method: "GET" },
    )
      .then(async (res) => {
        if (!res.ok || cancelled) {
          return;
        }
        const data = (await res.json()) as FxResolveResponseDto;
        if (!cancelled) {
          setFxRate(data.rateToPln);
          setFxSource(data.source);
          setFxCarryForwardInfo(data);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
    // Initial mount auto-resolve for non-PLN default instrument
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const handleInstrumentChange = (nextInstId: string) => {
    setInstrumentId(nextInstId);
    const nextInst = instruments.find((i) => i.id === nextInstId);
    if (nextInst) {
      void resolveFx(nextInst.currency, executedLocal);
    }
  };

  const handleDateChange = (nextDateLocal: string) => {
    setExecutedLocal(nextDateLocal);
    if (!editingTransaction && activeCurrency) {
      void resolveFx(activeCurrency, nextDateLocal);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setQtyError(null);

    if (!accountId) {
      setFormError("Please create and select a logical broker account first.");
      return;
    }
    if (!instrumentId) {
      setFormError("Please select an instrument.");
      return;
    }

    const decimalRegex = /^\d+(\.\d{1,12})?$/;
    const trimmedQty = quantity.trim();
    if (!decimalRegex.test(trimmedQty)) {
      setQtyError("Enter a valid non-negative decimal quantity.");
      qtyInputRef.current?.focus();
      return;
    }

    setBusy(true);
    try {
      const isEdit = editingTransaction !== null;
      const payloadBody = {
        accountId,
        instrumentId,
        type,
        executedAt: datetimeLocalToIsoUtc(executedLocal),
        quantity: type === "SPLIT" ? "0" : trimmedQty,
        unitPrice: type === "SPLIT" ? "0" : unitPrice.trim(),
        currency: activeCurrency,
        fxRateToPln: fxRate.trim() || undefined,
        fxSource,
        fee: fee.trim() || "0",
        ...(type === "SPLIT" ? { splitRatio: splitRatio.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : isEdit ? { notes: null } : {}),
      };

      const url = isEdit
        ? `/api/transactions/${editingTransaction.id}`
        : "/api/transactions";

      const response = await fetch(url, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadBody),
      });

      const responseJson = (await response.json().catch(() => null)) as
        | {
            transaction?: TransactionDto;
            code?: string;
            detail?: string;
            errors?: Array<{ pointer: string; code: string; message: string }>;
          }
        | null;

      if (!response.ok || !responseJson?.transaction) {
        const codePrefix = responseJson?.code ? `${responseJson.code}: ` : "";
        const message = `${codePrefix}${responseJson?.detail ?? "Failed to save transaction."}`;
        const qtyFieldErr = responseJson?.errors?.find(
          (e) => e.pointer === "/quantity" || e.code === "INSUFFICIENT_HOLDINGS",
        );

        if (qtyFieldErr || responseJson?.code === "INSUFFICIENT_HOLDINGS") {
          setQtyError(
            `${responseJson?.code ?? "VALIDATION_ERROR"}: ${qtyFieldErr?.message ?? responseJson?.detail ?? "Insufficient holdings."}`,
          );
          qtyInputRef.current?.focus();
        }
        setFormError(message);
        onErrorBanner(message);
        return;
      }

      onSaved(responseJson.transaction, isEdit);
    } catch {
      setFormError("Network error while saving ledger transaction.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      id="tx-modal"
      className="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-modal-title"
      aria-describedby="tx-modal-desc"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="m-auto w-full max-w-[38rem] rounded-[var(--ui-radius-lg)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-6 shadow-[var(--ui-shadow-lg)]">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2
              id="tx-modal-title"
              className="m-0 text-lg font-bold text-[var(--ui-text)]"
            >
              {editingTransaction
                ? "Edit Ledger Transaction"
                : "Record Ledger Transaction"}
            </h2>
            <p
              id="tx-modal-desc"
              className="mt-1 mb-0 text-sm text-[var(--ui-text-muted)]"
            >
              Supports 8-decimal fractional quantities, NBP FX carry-forward, and oversell validation.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ui-btn"
            aria-label="Close transaction modal"
          >
            Close
          </button>
        </div>

        {fxCarryForwardInfo?.isCarryForward ? (
          <div className="mb-3 rounded-[var(--ui-radius-sm)] border border-[#d97706] bg-[var(--ui-warning-bg)] px-3 py-2 text-[0.8125rem] text-[#78350f]">
            <strong>NBP Table A Auto-Resolve (AC-22):</strong> Date{" "}
            <code>{fxCarryForwardInfo.requestedDate}</code> resolved to prior business day{" "}
            <code>{fxCarryForwardInfo.resolvedRateDate}</code> rate{" "}
            <code>
              {fxCarryForwardInfo.rateToPln} {fxCarryForwardInfo.currency}/PLN
            </code>{" "}
            (<code>{fxCarryForwardInfo.source}</code>).
          </div>
        ) : null}

        {formError ? (
          <div
            role="alert"
            className="mb-3 rounded-[var(--ui-radius-sm)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] px-3 py-2 text-sm font-semibold text-[var(--ui-danger)]"
          >
            {formError}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} noValidate>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="mb-2">
              <label
                htmlFor="tx-account"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Logical Account
              </label>
              <select
                id="tx-account"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
              >
                {accounts.length === 0 ? (
                  <option value="">No accounts yet</option>
                ) : null}
                {accounts.map((acct) => (
                  <option key={acct.id} value={acct.id}>
                    {acct.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="mb-2">
              <label
                htmlFor="tx-type"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Operation Type
              </label>
              <select
                id="tx-type"
                value={type}
                onChange={(e) => setType(e.target.value as TransactionType)}
                className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
              >
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
                <option value="DIVIDEND">DIVIDEND</option>
                <option value="WHT">WHT (Withholding Tax)</option>
                <option value="FEE">FEE (Commission)</option>
                <option value="SPLIT">SPLIT (Split / Reverse Split)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="mb-2">
              <label
                htmlFor="tx-instrument"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Instrument (Ticker / ISIN)
              </label>
              <select
                id="tx-instrument"
                value={instrumentId}
                onChange={(e) => handleInstrumentChange(e.target.value)}
                className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
              >
                {instruments.map((inst) => {
                  const held = accountId
                    ? heldQuantities[`${accountId}::${inst.id}`]
                    : undefined;
                  return (
                    <option key={inst.id} value={inst.id}>
                      {inst.ticker} ({inst.isin ?? inst.mic})
                      {held ? ` — Held: ${held}` : ""}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="mb-2">
              <label
                htmlFor="tx-date"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Execution Date &amp; Time
              </label>
              <input
                id="tx-date"
                type="datetime-local"
                value={executedLocal}
                onChange={(e) => handleDateChange(e.target.value)}
                className="ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="mb-2">
              <label
                htmlFor="tx-qty"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Quantity (up to 8 decimals)
              </label>
              <input
                ref={qtyInputRef}
                id="tx-qty"
                type="text"
                inputMode="decimal"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                aria-describedby="tx-qty-error"
                aria-invalid={qtyError ? "true" : "false"}
                className={
                  qtyError
                    ? "ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-danger)] bg-[#fff5f5] px-3 py-2 text-base text-[var(--ui-text)]"
                    : "ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                }
                required
              />
              {qtyError ? (
                <p
                  id="tx-qty-error"
                  className="mt-1 mb-0 text-sm font-semibold text-[var(--ui-danger)]"
                >
                  {qtyError}
                </p>
              ) : null}
            </div>

            <div className="mb-2">
              <label
                htmlFor="tx-price"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Unit Price ({activeCurrency})
              </label>
              <input
                id="tx-price"
                type="text"
                inputMode="decimal"
                value={unitPrice}
                onChange={(e) => setUnitPrice(e.target.value)}
                className="ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="mb-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <label
                  htmlFor="tx-fx"
                  className="block text-sm font-semibold text-[var(--ui-text)]"
                >
                  FX Rate to PLN (Editable)
                </label>
                {activeCurrency !== "PLN" ? (
                  <button
                    type="button"
                    onClick={() => void resolveFx(activeCurrency, executedLocal)}
                    disabled={fxResolving}
                    className="text-xs font-semibold text-[var(--ui-primary)] underline"
                  >
                    {fxResolving ? "Resolving..." : "Auto-Resolve NBP"}
                  </button>
                ) : null}
              </div>
              <input
                id="tx-fx"
                type="text"
                inputMode="decimal"
                value={fxRate}
                onChange={(e) => {
                  setFxRate(e.target.value);
                  setFxSource(activeCurrency === "PLN" ? "IDENTITY_PLN" : "MANUAL");
                }}
                className="ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                required
              />
              <p className="mt-1 mb-0 text-[0.8125rem] text-[var(--ui-text-muted)]">
                Source: <code>{fxSource}</code>
              </p>
            </div>

            <div className="mb-2">
              <label
                htmlFor="tx-fee"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Commission / Fee ({activeCurrency})
              </label>
              <input
                id="tx-fee"
                type="text"
                inputMode="decimal"
                value={fee}
                onChange={(e) => setFee(e.target.value)}
                className="ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                required
              />
            </div>
          </div>

          {type === "SPLIT" ? (
            <div className="mb-3">
              <label
                htmlFor="tx-split-ratio"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Split Multiplier Ratio (e.g., 4 for 4:1, 0.1 for 1:10)
              </label>
              <input
                id="tx-split-ratio"
                type="text"
                inputMode="decimal"
                value={splitRatio}
                onChange={(e) => setSplitRatio(e.target.value)}
                className="ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
              />
            </div>
          ) : null}

          <div className="mb-3">
            <label
              htmlFor="tx-notes"
              className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
            >
              Notes (Optional)
            </label>
            <input
              id="tx-notes"
              type="text"
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Broker reference or tax note"
              className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
            />
          </div>

          <div className="mt-4 flex flex-wrap justify-end gap-3">
            <button type="button" onClick={onClose} className="ui-btn">
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="ui-btn ui-btn-primary disabled:opacity-60"
            >
              {busy
                ? "Saving..."
                : editingTransaction
                  ? "Update Ledger Entry"
                  : "Save Ledger Entry"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
