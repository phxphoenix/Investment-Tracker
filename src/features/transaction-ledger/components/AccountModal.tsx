"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { BrokerAccountDto, BrokerPreset } from "@/contracts/accounts";

export interface AccountModalProps {
  editingAccount: BrokerAccountDto | null;
  onClose: () => void;
  onSaved: (account: BrokerAccountDto, isEdit: boolean) => void;
}

export function AccountModal({
  editingAccount,
  onClose,
  onSaved,
}: AccountModalProps) {
  const [name, setName] = useState(editingAccount?.name ?? "");
  const [brokerPreset, setBrokerPreset] = useState<BrokerPreset>(
    editingAccount?.brokerPreset ?? "XTB",
  );
  const [currency, setCurrency] = useState(editingAccount?.currency ?? "PLN");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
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

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMessage("Account name is required.");
      nameInputRef.current?.focus();
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    try {
      const isEdit = editingAccount !== null;
      const url = isEdit
        ? `/api/accounts/${editingAccount.id}`
        : "/api/accounts";
      const response = await fetch(url, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmed,
          brokerPreset,
          currency,
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | { account?: BrokerAccountDto; detail?: string; code?: string }
        | null;

      if (!response.ok || !payload?.account) {
        setErrorMessage(
          payload?.detail ?? "Failed to save logical broker account.",
        );
        return;
      }

      onSaved(payload.account, isEdit);
    } catch {
      setErrorMessage("Network error while saving logical broker account.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      id="account-modal"
      className="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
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
              id="account-modal-title"
              className="m-0 text-lg font-bold text-[var(--ui-text)]"
            >
              {editingAccount
                ? "Edit Logical Broker Account"
                : "Create Logical Broker Account"}
            </h2>
            <p className="mt-1 mb-0 text-sm text-[var(--ui-text-muted)]">
              Organize holdings by broker or tax wrapper (XTB, mBank, IKE, IKZE, Crypto).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ui-btn"
            aria-label="Close account modal"
          >
            Close
          </button>
        </div>

        {errorMessage ? (
          <div
            role="alert"
            className="mb-3 rounded-[var(--ui-radius-sm)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] px-3 py-2 text-sm font-semibold text-[var(--ui-danger)]"
          >
            {errorMessage}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} noValidate>
          <div className="mb-3">
            <label
              htmlFor="acct-name"
              className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
            >
              Logical Account Name
            </label>
            <input
              ref={nameInputRef}
              id="acct-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., XTB IKZE"
              aria-invalid={errorMessage ? "true" : "false"}
              className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
              required
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="mb-3">
              <label
                htmlFor="acct-preset"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Default Broker Preset
              </label>
              <select
                id="acct-preset"
                value={brokerPreset}
                onChange={(e) => setBrokerPreset(e.target.value as BrokerPreset)}
                className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
              >
                <option value="XTB">XTB</option>
                <option value="MBANK">mBank eMakler</option>
                <option value="UNIVERSAL_CSV">Universal CSV</option>
                <option value="CUSTOM">Custom / Wallet</option>
              </select>
            </div>

            <div className="mb-3">
              <label
                htmlFor="acct-currency"
                className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
              >
                Account Currency
              </label>
              <select
                id="acct-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
              >
                <option value="PLN">PLN</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="GBP">GBP</option>
                <option value="CHF">CHF</option>
              </select>
            </div>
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
                : editingAccount
                  ? "Save Account"
                  : "Create Account"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
