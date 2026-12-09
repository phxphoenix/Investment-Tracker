"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth-client";

export interface TotpChallengeModalProps {
  open: boolean;
  email: string;
  onClose: () => void;
  onVerified: () => void;
}

export function TotpChallengeModal({
  open,
  email,
  onClose,
  onVerified,
}: TotpChallengeModalProps) {
  if (!open) {
    return null;
  }

  return (
    <TotpChallengeDialog
      email={email}
      onClose={onClose}
      onVerified={onVerified}
    />
  );
}

function TotpChallengeDialog({
  email,
  onClose,
  onVerified,
}: Omit<TotpChallengeModalProps, "open">) {
  const [code, setCode] = useState("");
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [onClose]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = code.trim();

    if (!useBackupCode && !/^\d{6}$/.test(trimmed)) {
      setErrorMessage("Enter a valid 6-digit numeric TOTP verification code.");
      inputRef.current?.focus();
      return;
    }
    if (useBackupCode && trimmed.length < 6) {
      setErrorMessage("Enter a valid backup recovery code.");
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const result = useBackupCode
        ? await authClient.twoFactor.verifyBackupCode({ code: trimmed })
        : await authClient.twoFactor.verifyTotp({ code: trimmed });

      if (result?.error) {
        setErrorMessage(
          result.error.message || "Invalid verification code. Please try again.",
        );
        inputRef.current?.focus();
        return;
      }

      setCode("");
      onVerified();
    } catch {
      setErrorMessage("Unable to verify code right now. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="totp-modal-title"
      aria-describedby="totp-modal-desc"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-[30rem] rounded-[var(--ui-radius-lg)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-6 shadow-[var(--ui-shadow-lg)]">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h2
              id="totp-modal-title"
              className="m-0 text-lg font-bold text-[var(--ui-text)]"
            >
              Two-Factor Authentication (TOTP)
            </h2>
            <p
              id="totp-modal-desc"
              className="mt-1 text-sm text-[var(--ui-text-muted)]"
            >
              Full session access is withheld until your 6-digit authenticator code is
              verified (AC-4).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ui-btn"
            aria-label="Close TOTP verification modal"
          >
            Close
          </button>
        </div>

        <div className="mb-4 flex items-center gap-4 rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] p-3">
          <svg width="48" height="48" viewBox="0 0 56 56" aria-hidden="true">
            <rect width="56" height="56" rx="6" fill="#ffffff" stroke="#cbd5e1" />
            <rect x="8" y="8" width="14" height="14" fill="#0f172a" />
            <rect x="34" y="8" width="14" height="14" fill="#0f172a" />
            <rect x="8" y="34" width="14" height="14" fill="#0f172a" />
            <rect x="26" y="24" width="8" height="8" fill="#1d4ed8" />
            <rect x="36" y="36" width="10" height="10" fill="#0f172a" />
          </svg>
          <div>
            <p className="m-0 text-sm font-semibold text-[var(--ui-text)]">
              Authenticator Challenge
            </p>
            <p className="m-0 text-xs text-[var(--ui-text-muted)]">
              Account: <code>{email}</code>
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="mb-4">
            <label
              htmlFor="totp-code-input"
              className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
            >
              {useBackupCode ? "Backup Recovery Code" : "6-Digit TOTP Code"}
            </label>
            <input
              ref={inputRef}
              id="totp-code-input"
              type="text"
              inputMode={useBackupCode ? "text" : "numeric"}
              maxLength={useBackupCode ? 24 : 6}
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
                if (errorMessage) {
                  setErrorMessage(null);
                }
              }}
              placeholder={useBackupCode ? "abcde-12345" : "482910"}
              aria-describedby="totp-code-error"
              aria-invalid={errorMessage ? "true" : "false"}
              className="ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)] aria-[invalid=true]:border-[var(--ui-danger)] aria-[invalid=true]:bg-red-50"
              required
            />
            {errorMessage ? (
              <p
                id="totp-code-error"
                role="alert"
                className="mt-1 text-sm font-semibold text-[var(--ui-danger)]"
              >
                {errorMessage}
              </p>
            ) : (
              <p id="totp-code-error" className="sr-only">
                No TOTP validation error
              </p>
            )}
          </div>

          <div className="mb-4">
            <button
              type="button"
              onClick={() => {
                setUseBackupCode((prev) => !prev);
                setCode("");
                setErrorMessage(null);
              }}
              className="min-h-[2.75rem] border-0 bg-transparent p-0 text-sm font-semibold text-[var(--ui-primary)] underline cursor-pointer"
            >
              {useBackupCode
                ? "Use 6-digit authenticator code instead"
                : "Use a backup recovery code instead"}
            </button>
          </div>

          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" onClick={onClose} className="ui-btn">
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="ui-btn ui-btn-primary disabled:opacity-60"
            >
              {submitting ? "Verifying..." : "Verify & Unlock Session"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
