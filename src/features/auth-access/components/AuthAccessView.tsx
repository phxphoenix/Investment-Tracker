"use client";

import { useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { TotpChallengeModal } from "./TotpChallengeModal";

export interface AuthAccessViewProps {
  initialMode: "signin" | "register";
  inviteOnlyMode: boolean;
  googleOAuthEnabled: boolean;
}

function getSafeRedirectPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return "/dashboard";
  }
  return raw;
}

export function AuthAccessView({
  initialMode,
  inviteOnlyMode,
  googleOAuthEnabled,
}: AuthAccessViewProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = getSafeRedirectPath(searchParams?.get("callbackUrl") ?? null);

  const [mode, setMode] = useState<"signin" | "register">(initialMode);

  // Sign-In state
  const [signinEmail, setSigninEmail] = useState("");
  const [signinPassword, setSigninPassword] = useState("");

  // Register state
  const [registerName, setRegisterName] = useState("");
  const [registerEmail, setRegisterEmail] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [bannerError, setBannerError] = useState<{
    title: string;
    detail: string;
  } | null>(null);
  const [inviteFieldError, setInviteFieldError] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);

  const [totpOpen, setTotpOpen] = useState(false);

  const switchMode = (nextMode: "signin" | "register") => {
    setMode(nextMode);
    setBannerError(null);
    setInviteFieldError(null);
    setFeedbackBanner(null);
  };

  const handleSignIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBannerError(null);
    setFeedbackBanner(null);

    if (!signinEmail.trim() || !signinPassword) {
      setBannerError({
        title: "422 VALIDATION_ERROR — Missing Credentials",
        detail: "Enter both your email address and password.",
      });
      return;
    }

    setSubmitting(true);
    try {
      const result = await authClient.signIn.email({
        email: signinEmail.trim().toLowerCase(),
        password: signinPassword,
      });

      if (result?.error) {
        setBannerError({
          title: "Authentication Failed",
          detail:
            result.error.message ||
            "Invalid credentials or account is not active.",
        });
        return;
      }

      const data = result?.data as { twoFactorRedirect?: boolean } | null;
      if (data?.twoFactorRedirect) {
        setTotpOpen(true);
        return;
      }

      router.push(callbackUrl);
      router.refresh();
    } catch {
      setBannerError({
        title: "Authentication Failed",
        detail: "Unable to complete sign-in. Please try again.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (!googleOAuthEnabled) {
      return;
    }
    setBannerError(null);
    setSubmitting(true);
    try {
      await authClient.signIn.social({
        provider: "google",
        callbackURL: callbackUrl,
      });
    } catch {
      setBannerError({
        title: "Google OAuth Unavailable",
        detail: "Could not start Google OAuth flow. Please try credentials.",
      });
      setSubmitting(false);
    }
  };

  const handleRegister = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBannerError(null);
    setInviteFieldError(null);
    setFeedbackBanner(null);

    if (inviteOnlyMode && inviteCode.trim().length === 0) {
      const msg =
        "Invite code is missing, expired, or has already been redeemed (HTTP 403 INVITE_REQUIRED).";
      setInviteFieldError(msg);
      setBannerError({
        title: "403 INVITE_REQUIRED — Registration Blocked",
        detail:
          "Invite-only registration mode is active. Missing, expired, or already-redeemed invite codes are rejected without creating an account.",
      });
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: registerName.trim(),
          email: registerEmail.trim().toLowerCase(),
          password: registerPassword,
          ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
        }),
      });

      const body = (await response.json().catch(() => null)) as {
        code?: string;
        detail?: string;
        errors?: Array<{ pointer: string; message: string }>;
        user?: { email?: string };
      } | null;

      if (!response.ok) {
        const errCode = body?.code ?? "VALIDATION_ERROR";
        const errDetail =
          body?.detail ?? "Registration failed. Check your details and try again.";

        if (errCode === "INVITE_REQUIRED" || errCode === "INVITE_INVALID") {
          setInviteFieldError(errDetail);
        }

        setBannerError({
          title: `${response.status} ${errCode} — Registration Blocked`,
          detail: errDetail,
        });
        return;
      }

      setFeedbackBanner(
        `Account registered for ${body?.user?.email ?? registerEmail}. Redirecting to your portfolio...`,
      );
      router.push(callbackUrl);
      router.refresh();
    } catch {
      setBannerError({
        title: "Registration Error",
        detail: "Network error while creating your account. Please try again.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-[var(--ui-bg)] text-[var(--ui-text)]">
      <a href="#main-content" className="sr-only ui-skip-link ui-btn ui-btn-primary">
        Skip to main content
      </a>

      <header className="ui-header">
        <div className="ui-header-inner">
          <div>
            <p className="ui-eyebrow">
              Vestra Ledger &middot; Multi-Tenant Auth &amp; Privacy Guard
            </p>
            <h1 className="ui-page-title">
              Authentication, Invite Gate &amp; Security Access
            </h1>
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-[36rem] px-4 py-8"
      >
        {bannerError ? (
          <section
            role="alert"
            className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] px-5 py-4 text-[var(--ui-danger)]"
          >
            <h2 className="m-0 text-base font-bold">{bannerError.title}</h2>
            <p className="mt-1 mb-0 text-sm">{bannerError.detail}</p>
          </section>
        ) : null}

        {feedbackBanner ? (
          <div
            role="status"
            aria-live="polite"
            className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-success)] bg-[var(--ui-success-bg)] px-4 py-3 text-sm font-medium text-[var(--ui-success)]"
          >
            {feedbackBanner}
          </div>
        ) : null}

        <article className="ui-card">
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="mb-4 flex flex-wrap gap-2 border-b border-[var(--ui-border)] pb-3"
          >
            <button
              type="button"
              role="tab"
              id="tab-signin"
              aria-selected={mode === "signin"}
              aria-controls="panel-signin"
              onClick={() => switchMode("signin")}
              className={
                mode === "signin"
                  ? "ui-btn border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] text-[var(--ui-primary)]"
                  : "ui-btn"
              }
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              id="tab-register"
              aria-selected={mode === "register"}
              aria-controls="panel-register"
              onClick={() => switchMode("register")}
              className={
                mode === "register"
                  ? "ui-btn border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] text-[var(--ui-primary)]"
                  : "ui-btn"
              }
            >
              {inviteOnlyMode ? "Register (Invite Only)" : "Register"}
            </button>
          </div>

          {mode === "signin" ? (
            <div id="panel-signin" role="tabpanel" aria-labelledby="tab-signin">
              <form onSubmit={handleSignIn} noValidate>
                <div className="mb-4">
                  <label
                    htmlFor="signin-email"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Email Address
                  </label>
                  <input
                    id="signin-email"
                    type="email"
                    autoComplete="email"
                    value={signinEmail}
                    onChange={(e) => setSigninEmail(e.target.value)}
                    placeholder="jan.kowalski@example.com"
                    className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    required
                  />
                </div>
                <div className="mb-4">
                  <label
                    htmlFor="signin-password"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Password (Argon2id)
                  </label>
                  <input
                    id="signin-password"
                    type="password"
                    autoComplete="current-password"
                    value={signinPassword}
                    onChange={(e) => setSigninPassword(e.target.value)}
                    className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="ui-btn ui-btn-primary w-full disabled:opacity-60"
                >
                  {submitting ? "Signing In..." : "Sign In with Credentials"}
                </button>
              </form>

              <div className="my-4 flex items-center gap-3 text-xs font-semibold uppercase text-[var(--ui-text-muted)]">
                <span className="h-px flex-1 bg-[var(--ui-border)]" />
                <span>or</span>
                <span className="h-px flex-1 bg-[var(--ui-border)]" />
              </div>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={!googleOAuthEnabled || submitting}
                className="ui-btn w-full disabled:cursor-not-allowed disabled:opacity-60"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" fill="#e2e8f0" />
                  <path
                    d="M12 7a5 5 0 1 0 4.6 7H12v-3h7.8c.1.6.2 1.3.2 2a8 8 0 1 1-2.3-5.7l-2.2 2.2A4.8 4.8 0 0 0 12 7z"
                    fill="#1d4ed8"
                  />
                </svg>
                Continue with Google OAuth
              </button>
              {!googleOAuthEnabled ? (
                <p className="mt-2 mb-0 text-xs text-[var(--ui-text-muted)]">
                  Google OAuth sign-in is disabled in this environment (
                  <code>FF_GOOGLE_OAUTH=false</code>).
                </p>
              ) : null}
              <p className="mt-3 mb-0 text-xs text-[var(--ui-text-muted)]">
                Session cookies use HttpOnly, Secure, SameSite=Lax with strict tenant
                RLS scoping.
              </p>
            </div>
          ) : (
            <div id="panel-register" role="tabpanel" aria-labelledby="tab-register">
              {inviteOnlyMode ? (
                <div className="mb-4 rounded-[var(--ui-radius-md)] border border-blue-300 bg-[var(--ui-primary-tint)] px-4 py-3 text-sm text-blue-950">
                  <strong>Invite-Only Gate Enabled:</strong> Registration requires a
                  single-use admin-issued invite code (<code>AC-2</code>).
                </div>
              ) : null}

              <form onSubmit={handleRegister} noValidate>
                <div className="mb-4">
                  <label
                    htmlFor="register-name"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Full Name
                  </label>
                  <input
                    id="register-name"
                    type="text"
                    autoComplete="name"
                    value={registerName}
                    onChange={(e) => setRegisterName(e.target.value)}
                    placeholder="Ewa Nowak"
                    className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    required
                  />
                </div>
                <div className="mb-4">
                  <label
                    htmlFor="register-email"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Email Address
                  </label>
                  <input
                    id="register-email"
                    type="email"
                    autoComplete="email"
                    value={registerEmail}
                    onChange={(e) => setRegisterEmail(e.target.value)}
                    placeholder="ewa.nowak@example.com"
                    className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    required
                  />
                </div>
                <div className="mb-4">
                  <label
                    htmlFor="register-password"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Password (min 10 chars)
                  </label>
                  <input
                    id="register-password"
                    type="password"
                    autoComplete="new-password"
                    minLength={10}
                    value={registerPassword}
                    onChange={(e) => setRegisterPassword(e.target.value)}
                    placeholder="Create strong password"
                    className="min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
                    required
                  />
                </div>
                <div className="mb-5">
                  <label
                    htmlFor="invite-code-input"
                    className="mb-1 block text-sm font-semibold text-[var(--ui-text)]"
                  >
                    Invite Code
                  </label>
                  <input
                    id="invite-code-input"
                    type="text"
                    value={inviteCode}
                    onChange={(e) => {
                      setInviteCode(e.target.value);
                      if (inviteFieldError) {
                        setInviteFieldError(null);
                      }
                    }}
                    placeholder="INV-2026-84K2"
                    aria-describedby="invite-code-hint invite-code-error"
                    aria-invalid={inviteFieldError ? "true" : "false"}
                    required={inviteOnlyMode}
                    className="ui-tabular min-h-[2.75rem] w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 font-mono text-base text-[var(--ui-text)] aria-[invalid=true]:border-[var(--ui-danger)] aria-[invalid=true]:bg-red-50"
                  />
                  <p
                    id="invite-code-hint"
                    className="mt-1 mb-0 text-xs text-[var(--ui-text-muted)]"
                  >
                    Consumed atomically inside a single DB transaction on signup.
                  </p>
                  {inviteFieldError ? (
                    <p
                      id="invite-code-error"
                      className="mt-1 mb-0 text-sm font-semibold text-[var(--ui-danger)]"
                    >
                      {inviteFieldError}
                    </p>
                  ) : (
                    <p id="invite-code-error" className="sr-only">
                      No invite code error
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="ui-btn ui-btn-primary w-full disabled:opacity-60"
                >
                  {submitting ? "Creating Account..." : "Create Account with Invite"}
                </button>
              </form>
            </div>
          )}
        </article>
      </main>

      <TotpChallengeModal
        open={totpOpen}
        email={signinEmail.trim().toLowerCase() || "user@example.com"}
        onClose={() => setTotpOpen(false)}
        onVerified={() => {
          setTotpOpen(false);
          router.push(callbackUrl);
          router.refresh();
        }}
      />
    </div>
  );
}
