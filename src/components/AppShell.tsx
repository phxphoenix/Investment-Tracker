"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Eye, EyeOff, ShieldAlert } from "lucide-react";
import { usePrivacyMode } from "./PrivacyProvider";

export interface NavItem {
  href: string;
  label: string;
  matchPrefix?: string;
}

const PRIMARY_NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Portfolio Dashboard", matchPrefix: "/dashboard" },
  { href: "/ledger", label: "Transaction Ledger", matchPrefix: "/ledger" },
  { href: "/import-export", label: "CSV Import / Export", matchPrefix: "/import-export" },
  { href: "/instruments", label: "Instrument Taxonomy", matchPrefix: "/instruments" },
  { href: "/settings/security", label: "Auth & Security", matchPrefix: "/settings" },
  { href: "/admin", label: "Admin Console", matchPrefix: "/admin" },
];

export interface ImpersonationBannerInfo {
  targetEmail: string;
  consentId: string;
  expiresAtLabel: string;
  onEndImpersonation?: () => void;
}

export function AppShell({
  title,
  eyebrow = "Vestra Ledger · Multi-Currency Wealth Analytics (Base: PLN)",
  headerActions,
  showPrivacyToggle = true,
  impersonation,
  children,
}: {
  title: string;
  eyebrow?: string;
  headerActions?: ReactNode;
  showPrivacyToggle?: boolean;
  impersonation?: ImpersonationBannerInfo | null;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "/";
  const { privacyMode, togglePrivacyMode } = usePrivacyMode();

  return (
    <div className="min-h-dvh flex flex-col">
      <a href="#main-content" className="sr-only ui-skip-link ui-btn ui-btn-primary">
        Skip to main content
      </a>

      {impersonation ? (
        <div
          className="ui-impersonation-banner"
          role="region"
          aria-label="Active support impersonation notice"
        >
          <div className="ui-impersonation-inner">
            <span className="inline-flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Support Impersonation Active: Viewing{" "}
                <strong>{impersonation.targetEmail}</strong> (Consent{" "}
                <code>{impersonation.consentId}</code>, expires{" "}
                {impersonation.expiresAtLabel}) — Every read is logged to{" "}
                <code>admin_audit_logs</code>.
              </span>
            </span>
            {impersonation.onEndImpersonation ? (
              <button
                type="button"
                className="ui-btn"
                onClick={impersonation.onEndImpersonation}
              >
                End Support View
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <header className="ui-header">
        <div className="ui-header-inner">
          <div>
            <p className="ui-eyebrow">{eyebrow}</p>
            <h1 className="ui-page-title">{title}</h1>
          </div>
          <div className="ui-header-actions">
            {showPrivacyToggle ? (
              <button
                type="button"
                className="ui-btn ui-btn-privacy"
                aria-pressed={privacyMode}
                onClick={togglePrivacyMode}
              >
                {privacyMode ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
                <span>Privacy Mode: {privacyMode ? "On" : "Off"}</span>
              </button>
            ) : null}
            {headerActions}
          </div>
        </div>
      </header>

      <div className="ui-shell w-full flex-1">
        <nav aria-label="Primary navigation" className="ui-card ui-nav-card">
          <ul className="ui-nav-list">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const isActive =
                pathname === item.href ||
                (item.href === "/dashboard" && pathname === "/") ||
                (item.matchPrefix ? pathname.startsWith(item.matchPrefix) : false);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={isActive ? "page" : undefined}
                    className="ui-btn ui-nav-link"
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <main id="main-content" tabIndex={-1} className="min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
}
