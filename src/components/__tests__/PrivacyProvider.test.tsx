// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/AppShell";
import { MonetaryValue, PrivacyProvider } from "@/components/PrivacyProvider";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
}));

describe("PrivacyProvider & AppShell (AC-21)", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    document.cookie = "vestra_privacy_mode=; Path=/; Max-Age=0";
  });

  it("masks monetary values when Privacy Mode is toggled on while preserving percentage text", async () => {
    const user = userEvent.setup();
    render(
      <PrivacyProvider>
        <AppShell title="Portfolio Overview">
          <div>
            <MonetaryValue value="125,430.50 PLN" currency="PLN" />
            <span data-percentage="true">+16.08%</span>
          </div>
        </AppShell>
      </PrivacyProvider>,
    );

    expect(screen.getByText("125,430.50 PLN")).toBeInTheDocument();
    expect(screen.getByText("+16.08%")).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: /Privacy Mode: Off/i });
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    await user.click(toggle);

    expect(screen.getByRole("button", { name: /Privacy Mode: On/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByText("125,430.50 PLN")).not.toBeInTheDocument();
    expect(screen.getByText("•••• PLN")).toBeInTheDocument();
    expect(screen.getByText("+16.08%")).toBeInTheDocument();
  });

  it("renders accessible impersonation banner when support impersonation is active", () => {
    render(
      <PrivacyProvider>
        <AppShell
          title="Portfolio Overview"
          impersonation={{
            targetEmail: "jan.kowalski@example.com",
            consentId: "cns_91a4",
            expiresAtLabel: "in 24m",
          }}
        >
          <p>Workspace body</p>
        </AppShell>
      </PrivacyProvider>,
    );

    const banner = screen.getByRole("region", {
      name: /Active support impersonation notice/i,
    });
    expect(banner).toHaveTextContent("jan.kowalski@example.com");
    expect(banner).toHaveTextContent("cns_91a4");
  });
});
