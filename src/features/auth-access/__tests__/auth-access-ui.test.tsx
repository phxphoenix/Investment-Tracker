// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivacyProvider } from "@/components/PrivacyProvider";
import { AuthAccessView } from "@/features/auth-access/components/AuthAccessView";
import { SecuritySettingsView } from "@/features/auth-access/components/SecuritySettingsView";

const pushMock = vi.fn();
const refreshMock = vi.fn();

vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/security",
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
  useSearchParams: () => new URLSearchParams(),
}));

const signInEmailMock = vi.fn();
const signInSocialMock = vi.fn();
const twoFactorEnableMock = vi.fn();
const twoFactorVerifyTotpMock = vi.fn();
const twoFactorDisableMock = vi.fn();

vi.mock("@/lib/auth-client", () => ({
  authClient: {
    signIn: {
      email: (...args: unknown[]) => signInEmailMock(...args),
      social: (...args: unknown[]) => signInSocialMock(...args),
    },
    twoFactor: {
      enable: (...args: unknown[]) => twoFactorEnableMock(...args),
      verifyTotp: (...args: unknown[]) => twoFactorVerifyTotpMock(...args),
      disable: (...args: unknown[]) => twoFactorDisableMock(...args),
    },
    signOut: vi.fn(),
  },
}));

describe("auth-access UI components (auth-access.html fidelity, AC-1, AC-2, AC-4, AC-27)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders Sign In and Invite-Only Register tabs, surfaces 403 INVITE_REQUIRED error, and enforces aria-invalid", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "INVITE_REQUIRED",
          detail: "Invite code is required for registration.",
          status: 403,
        }),
        { status: 403, headers: { "Content-Type": "application/problem+json" } },
      ),
    );

    render(
      <AuthAccessView
        initialMode="signin"
        inviteOnlyMode={true}
        googleOAuthEnabled={true}
      />,
    );

    const registerTab = screen.getByRole("tab", { name: /Register \(Invite Only\)/i });
    await user.click(registerTab);
    expect(registerTab).toHaveAttribute("aria-selected", "true");

    await user.type(screen.getByLabelText(/Full Name/i), "Ewa Nowak");
    await user.type(screen.getByLabelText(/Email Address/i), "ewa.nowak@example.com");
    await user.type(screen.getByLabelText(/Password/i), "StrongPass#2026");

    await user.click(screen.getByRole("button", { name: /Create Account with Invite/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/INVITE_REQUIRED/i);
    });
    expect(screen.getByLabelText(/Invite Code/i)).toHaveAttribute("aria-invalid", "true");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("opens accessible TOTP 2FA challenge dialog when signIn returns twoFactorRedirect and verifies 6-digit code (AC-4)", async () => {
    const user = userEvent.setup();
    signInEmailMock.mockResolvedValueOnce({
      data: { twoFactorRedirect: true },
      error: null,
    });
    twoFactorVerifyTotpMock.mockResolvedValueOnce({
      data: { token: "session-tok" },
      error: null,
    });

    render(
      <AuthAccessView
        initialMode="signin"
        inviteOnlyMode={true}
        googleOAuthEnabled={false}
      />,
    );

    await user.type(screen.getByLabelText(/Email Address/i), "jan@example.com");
    await user.type(screen.getByLabelText(/Password/i), "StrongPass#2026");
    await user.click(screen.getByRole("button", { name: /Sign In with Credentials/i }));

    const dialog = await screen.findByRole("dialog", {
      name: /Two-Factor Authentication \(TOTP\)/i,
    });
    expect(dialog).toBeInTheDocument();

    const codeInput = screen.getByLabelText(/6-Digit TOTP Code/i);
    await user.type(codeInput, "abc");
    await user.click(screen.getByRole("button", { name: /Verify & Unlock Session/i }));
    expect(codeInput).toHaveAttribute("aria-invalid", "true");

    await user.clear(codeInput);
    await user.type(codeInput, "482910");
    await user.click(screen.getByRole("button", { name: /Verify & Unlock Session/i }));

    await waitFor(() => {
      expect(twoFactorVerifyTotpMock).toHaveBeenCalledWith({ code: "482910" });
      expect(pushMock).toHaveBeenCalledWith("/dashboard");
    });
  });

  it("renders SecuritySettingsView with Support Consent Token generator, one-time token box, and immediate Revoke (AC-27)", async () => {
    const user = userEvent.setup();
    const consentId = "11111111-1111-4111-8111-111111111111";

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: consentId,
            expiresAt: "2026-12-09T18:30:00.000Z",
            revokedAt: null,
            createdAt: "2026-12-09T18:00:00.000Z",
            isActive: true,
            consentToken: "cst_example_7f2b91a4c8e0",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, id: consentId }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    render(
      <PrivacyProvider>
        <SecuritySettingsView
          user={{
            id: "22222222-2222-4222-8222-222222222222",
            email: "jan.kowalski@example.com",
            name: "Jan Kowalski",
            role: "USER",
            status: "ACTIVE",
            planTier: "PRO",
            twoFactorEnabled: false,
          }}
          initialConsents={[]}
        />
      </PrivacyProvider>,
    );

    expect(screen.getByText(/No active support consent tokens/i)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/Token Validity Window/i), "30");
    await user.click(screen.getByRole("button", { name: /Generate Consent Token/i }));

    expect(await screen.findByText("cst_example_7f2b91a4c8e0")).toBeInTheDocument();

    const revokeBtn = await screen.findByRole("button", { name: /Revoke/i });
    await user.click(revokeBtn);

    await waitFor(() => {
      expect(screen.getByText("Revoked")).toBeInTheDocument();
    });
  });

  it("completes TOTP 2FA enrollment modal flow and displays backup recovery codes (AC-4)", async () => {
    const user = userEvent.setup();
    twoFactorEnableMock.mockResolvedValueOnce({
      data: {
        totpURI: "otpauth://totp/Vestra%20Ledger:jan@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Vestra%20Ledger",
        backupCodes: ["abcde-12345", "fghij-67890"],
      },
      error: null,
    });
    twoFactorVerifyTotpMock.mockResolvedValueOnce({
      data: { status: true },
      error: null,
    });

    render(
      <PrivacyProvider>
        <SecuritySettingsView
          user={{
            id: "22222222-2222-4222-8222-222222222222",
            email: "jan.kowalski@example.com",
            name: "Jan Kowalski",
            role: "USER",
            status: "ACTIVE",
            planTier: "PRO",
            twoFactorEnabled: false,
          }}
          initialConsents={[]}
        />
      </PrivacyProvider>,
    );

    const enrollButtons = screen.getAllByRole("button", {
      name: /Enroll TOTP Authenticator/i,
    });
    await user.click(enrollButtons[0]!);

    const dialog = await screen.findByRole("dialog", {
      name: /Enroll TOTP Authenticator \(2FA\)/i,
    });
    expect(dialog).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Current Password/i), "StrongPass#2026");
    await user.click(screen.getByRole("button", { name: /Generate TOTP Secret/i }));

    expect(await screen.findByText("JBSWY3DPEHPK3PXP")).toBeInTheDocument();
    expect(screen.getByText("abcde-12345")).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Verify 6-Digit Code from App/i), "654321");
    await user.click(screen.getByRole("button", { name: /Confirm & Enable 2FA/i }));

    await waitFor(() => {
      expect(twoFactorVerifyTotpMock).toHaveBeenCalledWith({ code: "654321" });
      expect(screen.getByText("2FA Enabled")).toBeInTheDocument();
    });
  });

  it("closes TOTP challenge modal on Escape key", async () => {
    const user = userEvent.setup();
    signInEmailMock.mockResolvedValueOnce({
      data: { twoFactorRedirect: true },
      error: null,
    });

    render(
      <AuthAccessView
        initialMode="signin"
        inviteOnlyMode={true}
        googleOAuthEnabled={false}
      />,
    );

    await user.type(screen.getByLabelText(/Email Address/i), "jan@example.com");
    await user.type(screen.getByLabelText(/Password/i), "StrongPass#2026");
    await user.click(screen.getByRole("button", { name: /Sign In with Credentials/i }));

    expect(
      await screen.findByRole("dialog", { name: /Two-Factor Authentication \(TOTP\)/i }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Two-Factor Authentication \(TOTP\)/i }),
      ).not.toBeInTheDocument();
    });
  });
});
