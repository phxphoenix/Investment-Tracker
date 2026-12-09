"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import type {
  ConsentSummaryDto,
  CreatedConsentDto,
  SessionUserDto,
} from "@/contracts/auth";
import { authClient } from "@/lib/auth-client";
import { TotpChallengeModal } from "./TotpChallengeModal";

export interface SecuritySettingsViewProps {
  user: SessionUserDto;
  initialConsents: ConsentSummaryDto[];
}

function extractTotpSecret(totpURI: string): string {
  try {
    const url = new URL(totpURI);
    return url.searchParams.get("secret") ?? "";
  } catch {
    return "";
  }
}

export function SecuritySettingsView({
  user,
  initialConsents,
}: SecuritySettingsViewProps) {
  const router = useRouter();
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(user.twoFactorEnabled);
  const [consents, setConsents] = useState<ConsentSummaryDto[]>(initialConsents);
  const [ttlMinutes, setTtlMinutes] = useState("30");
  const [issuedConsent, setIssuedConsent] = useState<CreatedConsentDto | null>(null);
  const [issuedTtlLabel, setIssuedTtlLabel] = useState<string>("30");

  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [busyConsent, setBusyConsent] = useState(false);

  // TOTP Challenge Modal
  const [challengeOpen, setChallengeOpen] = useState(false);

  // TOTP Enrollment Modal State
  const [enrollModalOpen, setEnrollModalOpen] = useState(false);
  const [enrollPassword, setEnrollPassword] = useState("");
  const [enrollData, setEnrollData] = useState<{
    totpURI: string;
    backupCodes: string[];
  } | null>(null);
  const [enrollVerifyCode, setEnrollVerifyCode] = useState("");
  const [enrollBusy, setEnrollBusy] = useState(false);

  // Disable 2FA State
  const [disablePromptOpen, setDisablePromptOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");

  const handleGenerateConsent = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorBanner(null);
    setStatusBanner(null);
    setBusyConsent(true);
    try {
      const response = await fetch("/api/auth/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ttlMinutes: Number(ttlMinutes) }),
      });
      const payload = (await response.json().catch(() => null)) as
        | (CreatedConsentDto & { detail?: string })
        | null;

      if (!response.ok || !payload?.id) {
        setErrorBanner(
          payload?.detail ?? "Unable to generate support consent token.",
        );
        return;
      }

      setIssuedConsent(payload);
      setIssuedTtlLabel(ttlMinutes);
      setConsents((prev) => [
        {
          id: payload.id,
          expiresAt: payload.expiresAt,
          revokedAt: payload.revokedAt,
          createdAt: payload.createdAt,
          isActive: payload.isActive,
        },
        ...prev,
      ]);
      setStatusBanner(
        `Generated ${ttlMinutes}-minute support consent token. Share it only with authorized support.`,
      );
    } catch {
      setErrorBanner("Network error while generating support consent token.");
    } finally {
      setBusyConsent(false);
    }
  };

  const handleRevokeConsent = async (consentId: string) => {
    setErrorBanner(null);
    setStatusBanner(null);
    try {
      const response = await fetch(
        `/api/auth/consent?id=${encodeURIComponent(consentId)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        setErrorBanner("Failed to revoke support consent token.");
        return;
      }
      const revokedIso = new Date().toISOString();
      setConsents((prev) =>
        prev.map((item) =>
          item.id === consentId
            ? { ...item, revokedAt: revokedIso, isActive: false }
            : item,
        ),
      );
      if (issuedConsent?.id === consentId) {
        setIssuedConsent(null);
      }
      setStatusBanner("Support consent token revoked immediately.");
    } catch {
      setErrorBanner("Network error while revoking support consent token.");
    }
  };

  const handleStartEnrollment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorBanner(null);
    setEnrollBusy(true);
    try {
      const res = await authClient.twoFactor.enable({
        password: enrollPassword,
      });
      if (res?.error) {
        setErrorBanner(res.error.message || "Could not start 2FA enrollment.");
        return;
      }
      const data = res?.data as
        | { totpURI?: string; backupCodes?: string[] }
        | null;
      if (!data?.totpURI) {
        setErrorBanner("Unexpected 2FA enrollment response from server.");
        return;
      }
      setEnrollData({
        totpURI: data.totpURI,
        backupCodes: data.backupCodes ?? [],
      });
      setEnrollPassword("");
    } catch {
      setErrorBanner("Unable to start TOTP enrollment.");
    } finally {
      setEnrollBusy(false);
    }
  };

  const handleConfirmEnrollment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(enrollVerifyCode.trim())) {
      setErrorBanner("Enter a 6-digit authenticator code to finish enrollment.");
      return;
    }
    setEnrollBusy(true);
    setErrorBanner(null);
    try {
      const res = await authClient.twoFactor.verifyTotp({
        code: enrollVerifyCode.trim(),
      });
      if (res?.error) {
        setErrorBanner(res.error.message || "Invalid TOTP verification code.");
        return;
      }
      setTwoFactorEnabled(true);
      setEnrollModalOpen(false);
      setEnrollData(null);
      setEnrollVerifyCode("");
      setStatusBanner("TOTP Two-Factor Authentication is now active.");
      router.refresh();
    } catch {
      setErrorBanner("Unable to verify TOTP enrollment code.");
    } finally {
      setEnrollBusy(false);
    }
  };

  const handleDisableTwoFactor = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorBanner(null);
    setEnrollBusy(true);
    try {
      const res = await authClient.twoFactor.disable({
        password: disablePassword,
      });
      if (res?.error) {
        setErrorBanner(res.error.message || "Could not disable 2FA.");
        return;
      }
      setTwoFactorEnabled(false);
      setDisablePromptOpen(false);
      setDisablePassword("");
      setStatusBanner("Two-Factor Authentication has been disabled.");
      router.refresh();
    } catch {
      setErrorBanner("Unable to disable Two-Factor Authentication.");
    } finally {
      setEnrollBusy(false);
    }
  };

  const handleSignOut = async () => {
    await authClient.signOut();
    router.push("/login");
    router.refresh();
  };

  return (
    <AppShell
      title="Authentication, Invite Gate & Security Settings"
      eyebrow="Vestra Ledger · Multi-Tenant Auth & Privacy Guard"
      showPrivacyToggle={false}
      headerActions={
        <div className="flex flex-wrap gap-2">
          {twoFactorEnabled ? (
            <button
              type="button"
              onClick={() => setChallengeOpen(true)}
              className="ui-btn ui-btn-primary"
            >
              Verify TOTP 2FA
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setEnrollModalOpen(true)}
              className="ui-btn ui-btn-primary"
            >
              Enroll TOTP Authenticator
            </button>
          )}
          <button type="button" onClick={handleSignOut} className="ui-btn">
            Sign Out
          </button>
        </div>
      }
    >
      {errorBanner ? (
        <section
          role="alert"
          className="mb-4 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] px-4 py-3 text-sm font-semibold text-[var(--ui-danger)]"
        >
          {errorBanner}
        </section>
      ) : null}

      {statusBanner ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 rounded-[var(--ui-radius-md)] border border-[var(--ui-success)] bg-[var(--ui-success-bg)] px-4 py-3 text-sm font-medium text-[var(--ui-success)]"
        >
          {statusBanner}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5">
        <article className="ui-card">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
              Security Settings &amp; Privacy Consent
            </h2>
            <span
              className={
                twoFactorEnabled
                  ? "inline-block rounded-full bg-[var(--ui-success-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ui-success)]"
                  : "inline-block rounded-full bg-[var(--ui-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ui-warning)]"
              }
            >
              {twoFactorEnabled ? "2FA Enabled" : "2FA Not Enrolled"}
            </span>
          </div>

          <p className="mb-4 text-sm text-[var(--ui-text-muted)]">
            Authenticated Principal: <strong>{user.name}</strong> (
            <code>{user.email}</code>) &middot; Role: <strong>{user.role}</strong>{" "}
            &middot; Plan: <strong>{user.planTier}</strong>
          </p>

          <div className="ui-card mb-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="m-0 text-base font-semibold text-[var(--ui-text)]">
                  TOTP Authenticator (2FA)
                </h3>
                <p className="mt-1 mb-0 text-xs text-[var(--ui-text-muted)]">
                  {twoFactorEnabled
                    ? "Enrolled via RFC 6238 TOTP · Session requires 2FA verification on sign-in."
                    : "Your account is protected by Argon2id password hashing. Enroll an authenticator app for 2FA."}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {twoFactorEnabled ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setChallengeOpen(true)}
                      className="ui-btn"
                    >
                      Test 2FA Challenge
                    </button>
                    <button
                      type="button"
                      onClick={() => setDisablePromptOpen((prev) => !prev)}
                      className="ui-btn border-[var(--ui-danger)] text-[var(--ui-danger)]"
                    >
                      Disable 2FA
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setEnrollModalOpen(true)}
                    className="ui-btn ui-btn-primary"
                  >
                    Enroll TOTP Authenticator
                  </button>
                )}
              </div>
            </div>

            {disablePromptOpen ? (
              <form
                onSubmit={handleDisableTwoFactor}
                className="mt-4 flex flex-wrap items-end gap-3 border-t border-[var(--ui-border)] pt-4"
              >
                <div className="min-w-[14rem] flex-1">
                  <label
                    htmlFor="disable-2fa-password"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Confirm Password to Disable 2FA
                  </label>
                  <input
                    id="disable-2fa-password"
                    type="password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={enrollBusy}
                  className="ui-btn border-[var(--ui-danger)] text-[var(--ui-danger)]"
                >
                  Confirm Disable
                </button>
              </form>
            ) : null}
          </div>

          <div>
            <h3 className="m-0 text-base font-semibold text-[var(--ui-text)]">
              Support Consent Token (Privacy-by-Design)
            </h3>
            <p className="mt-1 mb-4 text-sm text-[var(--ui-text-muted)]">
              Administrators have <strong>zero default access</strong> to your
              portfolio. Issue a short-lived, revocable token only when requesting
              support.
            </p>

            {user.role !== "USER" ? (
              <p className="rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] px-3 py-2 text-sm text-[var(--ui-text-muted)]">
                Support consent tokens apply only to standard investor workspaces.
              </p>
            ) : (
              <>
                <form
                  onSubmit={handleGenerateConsent}
                  className="flex flex-wrap items-end gap-3"
                  noValidate
                >
                  <div className="min-w-[12rem] flex-1">
                    <label
                      htmlFor="consent-ttl-select"
                      className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                    >
                      Token Validity Window
                    </label>
                    <select
                      id="consent-ttl-select"
                      value={ttlMinutes}
                      onChange={(e) => setTtlMinutes(e.target.value)}
                      className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    >
                      <option value="15">15 minutes</option>
                      <option value="30">30 minutes (Recommended)</option>
                      <option value="60">60 minutes</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={busyConsent}
                    className="ui-btn ui-btn-primary disabled:opacity-60"
                  >
                    {busyConsent ? "Generating..." : "Generate Consent Token"}
                  </button>
                </form>

                {issuedConsent ? (
                  <div
                    aria-live="polite"
                    className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--ui-radius-sm)] border border-dashed border-[var(--ui-border-strong)] bg-[var(--ui-surface-muted)] p-3"
                  >
                    <div>
                      <span className="block text-xs text-[var(--ui-text-muted)]">
                        One-time plaintext token (hashed SHA-256 on server):
                      </span>
                      <code className="font-mono text-sm font-semibold text-[var(--ui-text)]">
                        {issuedConsent.consentToken}
                      </code>
                    </div>
                    <span className="ui-tabular inline-block rounded-full bg-[var(--ui-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ui-warning)]">
                      Expires in {issuedTtlLabel}m
                    </span>
                  </div>
                ) : null}

                <div className="mt-4 overflow-x-auto">
                  {consents.length === 0 ? (
                    <p className="rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] px-4 py-4 text-center text-sm text-[var(--ui-text-muted)]">
                      No active support consent tokens configured.
                    </p>
                  ) : (
                    <table
                      className="w-full border-collapse text-left"
                      aria-label="Active and historical support consent tokens"
                    >
                      <thead>
                        <tr className="bg-[var(--ui-surface-muted)] text-sm font-semibold text-[var(--ui-text-muted)]">
                          <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                            Consent ID
                          </th>
                          <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                            Expires
                          </th>
                          <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                            Status
                          </th>
                          <th scope="col" className="border-b border-[var(--ui-border)] p-3">
                            Action
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {consents.map((item) => {
                          const statusLabel = item.revokedAt
                            ? "Revoked"
                            : item.isActive
                              ? "Active"
                              : "Expired";
                          return (
                            <tr key={item.id}>
                              <td className="border-b border-[var(--ui-border)] p-3 font-mono text-sm">
                                <code>{item.id.slice(0, 8)}</code>
                              </td>
                              <td className="ui-tabular border-b border-[var(--ui-border)] p-3 text-sm">
                                {item.expiresAt}
                              </td>
                              <td className="border-b border-[var(--ui-border)] p-3">
                                <span
                                  className={
                                    item.isActive
                                      ? "inline-block rounded-full bg-[var(--ui-success-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ui-success)]"
                                      : "inline-block rounded-full bg-[var(--ui-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--ui-warning)]"
                                  }
                                >
                                  {statusLabel}
                                </span>
                              </td>
                              <td className="border-b border-[var(--ui-border)] p-3">
                                {item.isActive ? (
                                  <button
                                    type="button"
                                    onClick={() => handleRevokeConsent(item.id)}
                                    className="ui-btn border-[var(--ui-danger)] text-[var(--ui-danger)]"
                                  >
                                    Revoke
                                  </button>
                                ) : (
                                  <span className="text-xs text-[var(--ui-text-muted)]">
                                    Inactive
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            )}
          </div>
        </article>
      </div>

      {/* Enroll TOTP Modal */}
      {enrollModalOpen ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="enroll-totp-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setEnrollModalOpen(false);
            }
          }}
        >
          <div className="w-full max-w-[32rem] rounded-[var(--ui-radius-lg)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-6 shadow-[var(--ui-shadow-lg)]">
            <div className="mb-4 flex items-start justify-between gap-3">
              <h2
                id="enroll-totp-title"
                className="m-0 text-lg font-bold text-[var(--ui-text)]"
              >
                Enroll TOTP Authenticator (2FA)
              </h2>
              <button
                type="button"
                onClick={() => setEnrollModalOpen(false)}
                className="ui-btn"
              >
                Close
              </button>
            </div>

            {!enrollData ? (
              <form onSubmit={handleStartEnrollment} noValidate>
                <div className="mb-4">
                  <label
                    htmlFor="enroll-password"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Current Password
                  </label>
                  <input
                    id="enroll-password"
                    type="password"
                    value={enrollPassword}
                    onChange={(e) => setEnrollPassword(e.target.value)}
                    className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    required
                  />
                </div>
                <div className="flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setEnrollModalOpen(false)}
                    className="ui-btn"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={enrollBusy}
                    className="ui-btn ui-btn-primary"
                  >
                    {enrollBusy ? "Generating..." : "Generate TOTP Secret"}
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleConfirmEnrollment} noValidate>
                <div className="mb-4 rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] p-3 text-sm">
                  <p className="mt-0 mb-2 font-semibold text-[var(--ui-text)]">
                    Add this key to your authenticator app:
                  </p>
                  <p className="m-0 break-all font-mono text-xs text-[var(--ui-text)]">
                    Secret: <code>{extractTotpSecret(enrollData.totpURI)}</code>
                  </p>
                  <p className="mt-2 mb-0 break-all font-mono text-xs text-[var(--ui-text-muted)]">
                    URI: <code>{enrollData.totpURI}</code>
                  </p>
                </div>

                {enrollData.backupCodes.length > 0 ? (
                  <div className="mb-4 rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface-muted)] p-3">
                    <p className="mt-0 mb-2 text-xs font-semibold uppercase text-[var(--ui-text-muted)]">
                      Save Backup Recovery Codes
                    </p>
                    <ul className="m-0 grid grid-cols-2 gap-1 pl-4 font-mono text-xs">
                      {enrollData.backupCodes.map((bCode) => (
                        <li key={bCode}>{bCode}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="mb-4">
                  <label
                    htmlFor="enroll-verify-code"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Verify 6-Digit Code from App
                  </label>
                  <input
                    id="enroll-verify-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={enrollVerifyCode}
                    onChange={(e) => setEnrollVerifyCode(e.target.value)}
                    placeholder="482910"
                    className="ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    required
                  />
                </div>
                <div className="flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setEnrollModalOpen(false)}
                    className="ui-btn"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={enrollBusy}
                    className="ui-btn ui-btn-primary"
                  >
                    {enrollBusy ? "Activating..." : "Confirm & Enable 2FA"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}

      <TotpChallengeModal
        open={challengeOpen}
        email={user.email}
        onClose={() => setChallengeOpen(false)}
        onVerified={() => {
          setChallengeOpen(false);
          setStatusBanner("TOTP 2FA challenge verified cleanly.");
        }}
      />
    </AppShell>
  );
}
