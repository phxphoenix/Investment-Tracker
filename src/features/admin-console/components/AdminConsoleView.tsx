"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  AdminUserSummaryDto,
  CreatedInviteDto,
  ImpersonationStatusDto,
  InviteCodeDto,
} from "@/contracts/admin";
import type { AssetClass } from "@/contracts/instruments";
import { AppShell, type ImpersonationBannerInfo } from "@/components/AppShell";
import type {
  AdminAuditLogsPageDto,
  AdminConsoleBootstrapDto,
  AdminInstrumentDto,
  CorporateActionDto,
  DataHealthSummaryDto,
} from "../contracts";
import { AdminConsoleModal, type AdminModalState } from "./AdminConsoleModal";

type AdminTabId =
  | "overview"
  | "dictionary"
  | "health"
  | "users"
  | "audit";

function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) {
    return "Never";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

function getAuditBadgeClass(action: string): string {
  if (action.includes("DENIED") || action.includes("SUSPENDED")) {
    return "inline-block rounded-full bg-[var(--ui-danger-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-danger)]";
  }
  if (action.includes("IMPERSONATION")) {
    return "inline-block rounded-full bg-[var(--ui-warning-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-warning)]";
  }
  return "inline-block rounded-full bg-[var(--ui-success-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-success)]";
}

function getStatusBadgeClass(status: string): string {
  if (status === "ACTIVE" || status === "SUCCESS" || status === "FRESH") {
    return "inline-block rounded-full bg-[var(--ui-success-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-success)]";
  }
  if (status === "PENDING_APPROVAL" || status === "PARTIAL") {
    return "inline-block rounded-full bg-[var(--ui-warning-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-warning)]";
  }
  return "inline-block rounded-full bg-[var(--ui-danger-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-danger)]";
}

export function AdminConsoleView({
  initialData,
}: {
  initialData: AdminConsoleBootstrapDto;
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<AdminTabId>("overview");
  const [instruments, setInstruments] = useState<AdminInstrumentDto[]>(
    initialData.instruments,
  );
  const [corporateActions, setCorporateActions] = useState<
    CorporateActionDto[]
  >(initialData.corporateActions);
  const [dataHealth, setDataHealth] = useState<DataHealthSummaryDto>(
    initialData.dataHealth,
  );
  const [users, setUsers] = useState<AdminUserSummaryDto[]>(initialData.users);
  const [invites, setInvites] = useState<InviteCodeDto[]>(initialData.invites);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogsPageDto>(
    initialData.auditLogs,
  );
  const [impersonation, setImpersonation] = useState<ImpersonationStatusDto>(
    initialData.impersonationStatus,
  );

  const [latestCreatedInvite, setLatestCreatedInvite] =
    useState<CreatedInviteDto | null>(null);
  const [consentTokenInput, setConsentTokenInput] = useState("");
  const [consentTokenError, setConsentTokenError] = useState<string | null>(null);
  const [instSearchQuery, setInstSearchQuery] = useState("");
  const [auditActionFilter, setAuditActionFilter] = useState("");
  const [inviteExpiresDays, setInviteExpiresDays] = useState("7");

  const [isSyncing, setIsSyncing] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [modal, setModal] = useState<AdminModalState>({ mode: "closed" });
  const [modalError, setModalError] = useState<string | null>(null);

  const modalTriggerRef = useRef<HTMLButtonElement | null>(null);

  const filteredInstruments = useMemo(() => {
    const q = instSearchQuery.trim().toLowerCase();
    if (!q) {
      return instruments;
    }
    return instruments.filter(
      (i) =>
        i.ticker.toLowerCase().includes(q) ||
        i.name.toLowerCase().includes(q) ||
        i.mic.toLowerCase().includes(q) ||
        (i.isin ?? "").toLowerCase().includes(q),
    );
  }, [instruments, instSearchQuery]);

  const refreshAuditLogs = useCallback(
    async (page = 1, actionFilter = auditActionFilter) => {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(auditLogs.limit),
      });
      if (actionFilter.trim()) {
        params.set("action", actionFilter.trim());
      }
      const res = await fetch(`/api/admin/audit-logs?${params.toString()}`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const body = (await res.json()) as AdminAuditLogsPageDto;
        setAuditLogs(body);
      }
    },
    [auditActionFilter, auditLogs.limit],
  );

  const openModal = useCallback(
    (nextModal: AdminModalState, trigger: HTMLButtonElement | null) => {
      modalTriggerRef.current = trigger;
      setModalError(null);
      setModal(nextModal);
    },
    [],
  );

  const closeModal = useCallback(() => {
    setModal({ mode: "closed" });
    setModalError(null);
    window.setTimeout(() => {
      modalTriggerRef.current?.focus();
    }, 0);
  }, []);

  const handleManualSync = useCallback(async () => {
    setIsSyncing(true);
    setBannerError(null);
    setStatusNotice(null);
    try {
      const res = await fetch("/api/admin/data-health/sync", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const body = (await res.json().catch(() => null)) as {
        syncResult?: {
          targetsCount: number;
          quotesSucceeded: number;
          quotesFailed: number;
          fxRatesUpserted: number;
        };
        dataHealth?: DataHealthSummaryDto;
        detail?: string;
      } | null;

      if (!res.ok || !body?.dataHealth) {
        setBannerError(body?.detail ?? "Failed to execute manual market sync.");
        return;
      }

      setDataHealth(body.dataHealth);
      setStatusNotice(
        `Manual market sync completed: ${body.syncResult?.quotesSucceeded ?? 0} quotes updated, ${body.syncResult?.fxRatesUpserted ?? 0} FX rates cached.`,
      );
      await refreshAuditLogs(1);
    } catch {
      setBannerError("Network error while executing manual market sync.");
    } finally {
      setIsSyncing(false);
    }
  }, [refreshAuditLogs]);

  const handleGenerateInvite = useCallback(async () => {
    setIsMutating(true);
    setBannerError(null);
    setStatusNotice(null);
    try {
      const days = Math.min(90, Math.max(1, Number(inviteExpiresDays) || 7));
      const res = await fetch("/api/admin/invites", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ expiresInDays: days }),
      });
      const body = (await res.json().catch(() => null)) as
        | (CreatedInviteDto & { detail?: string })
        | null;

      if (!res.ok || !body?.inviteCode) {
        setBannerError(body?.detail ?? "Unable to generate invite code.");
        return;
      }

      setLatestCreatedInvite(body);
      setInvites((prev) => [body, ...prev]);
      setStatusNotice(`Single-use invite generated: ${body.inviteCode}`);
      await refreshAuditLogs(1);
    } catch {
      setBannerError("Network error while generating invite code.");
    } finally {
      setIsMutating(false);
    }
  }, [inviteExpiresDays, refreshAuditLogs]);

  const handleUpdateUser = useCallback(
    async (
      userId: string,
      patch: {
        status?: "ACTIVE" | "SUSPENDED" | "PENDING_APPROVAL";
        planTier?: "FREE" | "PRO";
        resetTwoFactor?: boolean;
      },
      noticeLabel: string,
    ) => {
      setIsMutating(true);
      setBannerError(null);
      setStatusNotice(null);
      try {
        const res = await fetch(`/api/admin/users/${userId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(patch),
        });
        const body = (await res.json().catch(() => null)) as {
          user?: AdminUserSummaryDto;
          detail?: string;
        } | null;

        if (!res.ok || !body?.user) {
          setBannerError(body?.detail ?? "Failed to update user access metadata.");
          return;
        }

        setUsers((prev) =>
          prev.map((u) => (u.id === userId ? body.user! : u)),
        );
        setStatusNotice(noticeLabel);
        await refreshAuditLogs(1);
      } catch {
        setBannerError("Network error while updating user metadata.");
      } finally {
        setIsMutating(false);
      }
    },
    [refreshAuditLogs],
  );

  const handleStartImpersonation = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      const token = consentTokenInput.trim();
      if (token.length < 16) {
        setConsentTokenError(
          "403 ADMIN_CONSENT_REQUIRED: Enter a valid unexpired user support consent token.",
        );
        return;
      }

      setIsMutating(true);
      setConsentTokenError(null);
      setBannerError(null);
      setStatusNotice(null);

      try {
        const res = await fetch("/api/admin/impersonation/start", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ consentToken: token }),
        });
        const body = (await res.json().catch(() => null)) as
          | (ImpersonationStatusDto & { detail?: string; code?: string })
          | null;

        if (!res.ok || !body?.active) {
          const msg =
            body?.detail ??
            "403 ADMIN_CONSENT_REQUIRED: Support consent token rejected.";
          setConsentTokenError(msg);
          setBannerError(msg);
          await refreshAuditLogs(1);
          return;
        }

        setImpersonation(body);
        setConsentTokenInput("");
        setStatusNotice(
          `Consent-based impersonation started for ${body.targetEmail}.`,
        );
        await refreshAuditLogs(1);
        router.refresh();
      } catch {
        setBannerError("Network error while starting impersonation session.");
      } finally {
        setIsMutating(false);
      }
    },
    [consentTokenInput, refreshAuditLogs, router],
  );

  const handleStopImpersonation = useCallback(async () => {
    setIsMutating(true);
    setBannerError(null);
    try {
      const res = await fetch("/api/admin/impersonation/stop", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        setImpersonation({ active: false });
        setStatusNotice("Support impersonation session ended and audited.");
        await refreshAuditLogs(1);
        router.refresh();
      }
    } finally {
      setIsMutating(false);
    }
  }, [refreshAuditLogs, router]);

  const handleSubmitSplit = useCallback(
    async (payload: {
      instrumentId: string;
      effectiveDate: string;
      splitRatio: string;
      notes?: string;
    }) => {
      setIsMutating(true);
      setModalError(null);
      try {
        const res = await fetch(
          `/api/admin/instruments/${payload.instrumentId}/corporate-split`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              effectiveDate: payload.effectiveDate,
              splitRatio: payload.splitRatio,
              notes: payload.notes,
            }),
          },
        );
        const body = (await res.json().catch(() => null)) as {
          corporateAction?: CorporateActionDto;
          detail?: string;
        } | null;

        if (!res.ok || !body?.corporateAction) {
          setModalError(body?.detail ?? "Unable to publish corporate split.");
          return;
        }

        setCorporateActions((prev) => [body.corporateAction!, ...prev]);
        setStatusNotice(
          `Global SPLIT published for ${body.corporateAction.ticker} (${body.corporateAction.splitRatio}) and audit-logged.`,
        );
        closeModal();
        await refreshAuditLogs(1);
      } catch {
        setModalError("Network error while publishing corporate split.");
      } finally {
        setIsMutating(false);
      }
    },
    [closeModal, refreshAuditLogs],
  );

  const handleSubmitCreateInstrument = useCallback(
    async (payload: {
      isin: string | null;
      ticker: string;
      mic: string;
      name: string;
      assetClass: AssetClass;
      listingCountry: string;
      exposureRegion: string;
      currency: string;
      isActive: boolean;
    }) => {
      setIsMutating(true);
      setModalError(null);
      try {
        const res = await fetch("/api/admin/instruments", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => null)) as {
          instrument?: AdminInstrumentDto;
          detail?: string;
        } | null;

        if (!res.ok || !body?.instrument) {
          setModalError(body?.detail ?? "Unable to create global instrument.");
          return;
        }

        setInstruments((prev) => [...prev, body.instrument!]);
        setStatusNotice(
          `Global instrument ${body.instrument.ticker} (${body.instrument.mic}) created and audited.`,
        );
        closeModal();
        await refreshAuditLogs(1);
      } catch {
        setModalError("Network error while creating global instrument.");
      } finally {
        setIsMutating(false);
      }
    },
    [closeModal, refreshAuditLogs],
  );

  const handleSubmitEditInstrument = useCallback(
    async (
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
    ) => {
      setIsMutating(true);
      setModalError(null);
      try {
        const res = await fetch(`/api/admin/instruments/${instrumentId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => null)) as {
          instrument?: AdminInstrumentDto;
          detail?: string;
        } | null;

        if (!res.ok || !body?.instrument) {
          setModalError(body?.detail ?? "Unable to update global instrument.");
          return;
        }

        setInstruments((prev) =>
          prev.map((i) => (i.id === instrumentId ? body.instrument! : i)),
        );
        setStatusNotice(
          `Global instrument ${body.instrument.ticker} updated and audited.`,
        );
        closeModal();
        await refreshAuditLogs(1);
      } catch {
        setModalError("Network error while updating global instrument.");
      } finally {
        setIsMutating(false);
      }
    },
    [closeModal, refreshAuditLogs],
  );

  const impersonationBanner: ImpersonationBannerInfo | null = useMemo(() => {
    if (
      !impersonation.active ||
      !impersonation.targetEmail ||
      !impersonation.consentId ||
      !impersonation.expiresAt
    ) {
      return null;
    }
    return {
      targetEmail: impersonation.targetEmail,
      consentId: impersonation.consentId,
      expiresAtLabel: formatUtcTimestamp(impersonation.expiresAt),
      onEndImpersonation: () => {
        void handleStopImpersonation();
      },
    };
  }, [impersonation, handleStopImpersonation]);

  return (
    <AppShell
      title="Admin Console: Market Health, Splits, Access & Audit Logs"
      eyebrow="Vestra Ledger · Privacy-by-Design Governance"
      showPrivacyToggle={false}
      impersonation={impersonationBanner}
      headerActions={
        <>
          <button
            type="button"
            className="ui-btn"
            disabled={isSyncing}
            onClick={() => void handleManualSync()}
          >
            {isSyncing ? "Syncing..." : "Trigger Manual Sync"}
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            aria-haspopup="dialog"
            onClick={(e) => openModal({ mode: "split" }, e.currentTarget)}
          >
            + Publish Global Split / Instrument
          </button>
        </>
      }
    >
      {/* Zero Default Portfolio Access Guardrail Banner (AC-25) */}
      <section
        className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[var(--ui-radius-md)] border border-slate-700 bg-slate-900 px-5 py-4 text-slate-50"
        aria-label="Zero Default Portfolio Access Policy"
      >
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-base font-bold text-white">
            Zero Default Portfolio Access Enforced (Privacy-by-Design · AC-25)
          </h2>
          <p className="mt-1 mb-0 text-sm text-slate-300">
            Administrators have zero read access to user balances, holdings, or
            transactions (<code>HTTP 403 ADMIN_CONSENT_REQUIRED</code>) unless
            an unexpired user-issued consent token is active and every action is
            logged immutably.
          </p>
        </div>
        <span className="inline-block rounded-full bg-[var(--ui-success-bg)] px-3 py-1 text-xs font-bold text-[var(--ui-success)]">
          RLS + Guard Active
        </span>
      </section>

      {bannerError ? (
        <section
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-4 text-[var(--ui-danger)]"
          role="alert"
        >
          <div>
            <h2 className="m-0 text-base font-bold">
              Governance Action Blocked / Error
            </h2>
            <p className="mt-1 mb-0 text-sm">{bannerError}</p>
          </div>
          <button
            type="button"
            className="ui-btn"
            onClick={() => setBannerError(null)}
          >
            Dismiss
          </button>
        </section>
      ) : null}

      {statusNotice ? (
        <div
          className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-success)] bg-[var(--ui-success-bg)] px-4 py-3 text-sm font-semibold text-[var(--ui-success)]"
          role="status"
          aria-live="polite"
        >
          {statusNotice}
        </div>
      ) : null}

      {/* Market Data Health KPIs (AC-23, AC-24) */}
      <div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <article className="ui-card">
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            Deduplicated Active Targets
          </p>
          <p className="ui-tabular mt-1 mb-0 text-2xl font-bold">
            {dataHealth.activeTargetsCount} Active
          </p>
          <p className="mt-1 mb-0 text-xs text-[var(--ui-text-muted)]">
            Fetched once across all tenants (AC-23)
          </p>
        </article>
        <article className="ui-card">
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            Cached Quote Freshness
          </p>
          <p className="ui-tabular mt-1 mb-0 text-2xl font-bold">
            {dataHealth.freshCount} /{" "}
            {dataHealth.freshCount + dataHealth.staleOrErrorCount} Fresh
          </p>
          <p className="mt-1 mb-0 text-xs">
            <span
              className={
                dataHealth.staleOrErrorCount > 0
                  ? "inline-block rounded-full bg-[var(--ui-warning-bg)] px-2 py-0.5 font-bold text-[var(--ui-warning)]"
                  : "inline-block rounded-full bg-[var(--ui-success-bg)] px-2 py-0.5 font-bold text-[var(--ui-success)]"
              }
            >
              {dataHealth.staleOrErrorCount} Stale / Missing / Error
            </span>
          </p>
        </article>
        <article className="ui-card">
          <p className="m-0 text-sm font-semibold text-[var(--ui-text-muted)]">
            NBP Table A &amp; Sync Telemetry
          </p>
          <p className="ui-tabular mt-1 mb-0 text-base font-bold">
            Sync: {formatUtcTimestamp(dataHealth.lastSyncAt)}
          </p>
          <p className="ui-tabular mt-1 mb-0 text-xs text-[var(--ui-text-muted)]">
            NBP FX: {formatUtcTimestamp(dataHealth.lastNbpFxAt)}
          </p>
        </article>
      </div>

      {/* Section Tabs */}
      <div
        className="mb-5 flex flex-wrap gap-2"
        role="tablist"
        aria-label="Admin console sections"
      >
        {(
          [
            { id: "overview", label: "Overview & Governance" },
            { id: "dictionary", label: `Global Dictionary & Splits (${instruments.length})` },
            { id: "health", label: `Market Data Health (${dataHealth.staleOrErrorCount} alerts)` },
            { id: "users", label: `Users & Invites (${users.length})` },
            { id: "audit", label: `Impersonation & Audit Logs (${auditLogs.total})` },
          ] as const
        ).map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`panel-${tab.id}`}
              className={`ui-btn ${selected ? "ui-btn-primary" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === "overview" ? (
        <section
          id="panel-overview"
          role="tabpanel"
          aria-labelledby="tab-overview"
        >
          <div className="mb-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* User Access & Invite Quick Card */}
            <article className="ui-card">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="m-0 text-lg font-semibold">
                  User Access &amp; Invite Codes (AC-2, AC-26)
                </h3>
                <button
                  type="button"
                  className="ui-btn"
                  disabled={isMutating}
                  onClick={() => void handleGenerateInvite()}
                >
                  Generate Invite Code
                </button>
              </div>
              {latestCreatedInvite ? (
                <p className="mt-0 mb-3 rounded-[var(--ui-radius-sm)] bg-[var(--ui-primary-tint)] px-3 py-2 text-sm text-[var(--ui-text)]">
                  Latest single-use invite:{" "}
                  <code className="font-bold">{latestCreatedInvite.inviteCode}</code>{" "}
                  (copy now — stored as SHA-256 hash)
                </p>
              ) : (
                <p className="mt-0 mb-3 text-xs text-[var(--ui-text-muted)]">
                  {invites.filter((i) => !i.usedAt).length} unused invite codes
                  available. Zero portfolio balances displayed.
                </p>
              )}

              <div className="overflow-x-auto">
                <table
                  className="w-full border-collapse text-left text-sm"
                  aria-label="User metadata table without portfolio balances"
                >
                  <thead>
                    <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                      <th className="border-b border-[var(--ui-border)] p-2.5">User Email</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Status &amp; Plan</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">2FA</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Controls</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.slice(0, 6).map((user) => (
                      <tr key={user.id}>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <code>{user.email}</code>
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <span className={getStatusBadgeClass(user.status)}>
                            {user.status}
                          </span>{" "}
                          · {user.planTier}
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          {user.twoFactorEnabled ? "Enabled" : "Off"}
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <div className="flex flex-wrap gap-1.5">
                            {user.twoFactorEnabled ? (
                              <button
                                type="button"
                                className="ui-btn"
                                disabled={isMutating}
                                onClick={() =>
                                  void handleUpdateUser(
                                    user.id,
                                    { resetTwoFactor: true },
                                    `2FA reset recorded for ${user.email}.`,
                                  )
                                }
                              >
                                Reset 2FA
                              </button>
                            ) : null}
                            {user.status !== "ACTIVE" ? (
                              <button
                                type="button"
                                className="ui-btn"
                                disabled={isMutating}
                                onClick={() =>
                                  void handleUpdateUser(
                                    user.id,
                                    { status: "ACTIVE" },
                                    `User ${user.email} activated.`,
                                  )
                                }
                              >
                                Activate
                              </button>
                            ) : user.role !== "ADMIN" ? (
                              <button
                                type="button"
                                className="ui-btn"
                                disabled={isMutating}
                                onClick={() =>
                                  void handleUpdateUser(
                                    user.id,
                                    { status: "SUSPENDED" },
                                    `User ${user.email} suspended.`,
                                  )
                                }
                              >
                                Suspend
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>

            {/* Consent-Based Support Impersonation Card */}
            <article className="ui-card">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="m-0 text-lg font-semibold">
                  Consent-Based Support Impersonation (AC-27)
                </h3>
                <span
                  className={
                    impersonation.active
                      ? "inline-block rounded-full bg-[var(--ui-success-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--ui-success)]"
                      : "inline-block rounded-full bg-[var(--ui-warning-bg)] px-2.5 py-0.5 text-xs font-bold text-[var(--ui-warning)]"
                  }
                >
                  {impersonation.active
                    ? `Active: ${impersonation.targetEmail}`
                    : "No Active Session"}
                </span>
              </div>
              <form
                onSubmit={(e) => void handleStartImpersonation(e)}
                className="mb-3 flex flex-wrap items-end gap-3"
                noValidate
              >
                <div className="min-w-[14rem] flex-1">
                  <label
                    htmlFor="consent-token-input"
                    className="mb-1 block text-sm font-semibold"
                  >
                    User-Issued Consent Token
                  </label>
                  <input
                    id="consent-token-input"
                    type="text"
                    className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                    value={consentTokenInput}
                    onChange={(e) => {
                      setConsentTokenInput(e.target.value);
                      setConsentTokenError(null);
                    }}
                    placeholder="cst_..."
                    aria-invalid={Boolean(consentTokenError)}
                    aria-describedby={
                      consentTokenError ? "consent-token-error" : undefined
                    }
                  />
                  {consentTokenError ? (
                    <p
                      id="consent-token-error"
                      className="mt-1 mb-0 text-sm font-semibold text-[var(--ui-danger)]"
                      role="alert"
                    >
                      {consentTokenError}
                    </p>
                  ) : null}
                </div>
                <button
                  type="submit"
                  className="ui-btn ui-btn-primary"
                  disabled={isMutating}
                >
                  Start Support View
                </button>
              </form>
              {impersonation.active ? (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--ui-radius-sm)] border border-[#d97706] bg-[var(--ui-warning-bg)] p-3 text-sm">
                  <span>
                    Viewing <strong>{impersonation.targetEmail}</strong> until{" "}
                    {formatUtcTimestamp(impersonation.expiresAt)}.
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="ui-btn"
                      onClick={() => router.push("/dashboard")}
                    >
                      Open User Dashboard
                    </button>
                    <button
                      type="button"
                      className="ui-btn"
                      onClick={() => void handleStopImpersonation()}
                    >
                      End Support View
                    </button>
                  </div>
                </div>
              ) : null}
              <p className="m-0 text-xs text-[var(--ui-text-muted)]">
                Only user-generated tokens unlock temporary read access to that
                user&apos;s workspace. Every endpoint hit writes an immutable
                audit log entry.
              </p>
            </article>
          </div>

          {/* Recent Immutable Audit Logs */}
          <article className="ui-card">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 text-lg font-semibold">
                Immutable Admin Audit Log (Append-Only)
              </h3>
              <span className="text-xs text-[var(--ui-text-muted)]">
                <code>REVOKE UPDATE, DELETE, TRUNCATE</code> + PostgreSQL
                immutability trigger active
              </span>
            </div>
            {auditLogs.items.length === 0 ? (
              <p className="my-4 text-sm text-[var(--ui-text-muted)]">
                No audit log events recorded yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                      <th className="border-b border-[var(--ui-border)] p-2.5">Timestamp (UTC)</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Admin</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Action</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Target / Resource</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.items.slice(0, 10).map((entry) => (
                      <tr key={entry.id}>
                        <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                          {formatUtcTimestamp(entry.createdAt)}
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <code>{entry.adminEmail ?? entry.adminId}</code>
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <span className={getAuditBadgeClass(entry.action)}>
                            {entry.action}
                          </span>
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <code>
                            {entry.targetEmail ?? entry.resourceId}
                          </code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        </section>
      ) : null}

      {/* TAB 2: GLOBAL DICTIONARY & SPLITS */}
      {activeTab === "dictionary" ? (
        <section
          id="panel-dictionary"
          role="tabpanel"
          aria-labelledby="tab-dictionary"
          className="space-y-5"
        >
          <article className="ui-card">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="m-0 text-lg font-semibold">
                  Global Instrument Dictionary (AC-26)
                </h3>
                <p className="mt-1 mb-0 text-xs text-[var(--ui-text-muted)]">
                  Manage global tickers, MICs, ISINs, asset classes, and
                  active market sync flags.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="admin-inst-search" className="sr-only">
                  Search global instruments
                </label>
                <input
                  id="admin-inst-search"
                  type="search"
                  className="min-h-11 rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-sm"
                  value={instSearchQuery}
                  onChange={(e) => setInstSearchQuery(e.target.value)}
                  placeholder="Search ticker, ISIN, MIC..."
                />
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  onClick={(e) =>
                    openModal({ mode: "create-instrument" }, e.currentTarget)
                  }
                >
                  + Add Global Instrument
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                    <th className="border-b border-[var(--ui-border)] p-2.5">Ticker / MIC</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Name / ISIN</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Class / Region</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Cached Quote</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Status</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredInstruments.map((inst) => (
                    <tr key={inst.id}>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <strong>{inst.ticker}</strong>
                        <div className="text-xs text-[var(--ui-text-muted)]">
                          <code>{inst.mic}</code> · {inst.currency}
                        </div>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        {inst.name}
                        <div className="text-xs text-[var(--ui-text-muted)]">
                          <code>{inst.isin ?? "No ISIN"}</code>
                        </div>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        {inst.assetClass}
                        <div className="text-xs text-[var(--ui-text-muted)]">
                          {inst.listingCountry} → {inst.exposureRegion}
                        </div>
                      </td>
                      <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                        {inst.cachedPrice
                          ? `${inst.cachedPrice} ${inst.priceCurrency ?? inst.currency}`
                          : "—"}
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <span
                          className={getStatusBadgeClass(
                            inst.isActive ? "ACTIVE" : "SUSPENDED",
                          )}
                        >
                          {inst.isActive ? "ACTIVE" : "INACTIVE"}
                        </span>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="ui-btn"
                            onClick={(e) =>
                              openModal(
                                { mode: "edit-instrument", instrument: inst },
                                e.currentTarget,
                              )
                            }
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="ui-btn"
                            onClick={(e) =>
                              openModal(
                                { mode: "split", instrumentId: inst.id },
                                e.currentTarget,
                              )
                            }
                          >
                            Record Split
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </article>

          <article className="ui-card">
            <h3 className="mt-0 mb-3 text-lg font-semibold">
              Published Global Corporate Actions (SPLIT)
            </h3>
            {corporateActions.length === 0 ? (
              <p className="m-0 text-sm text-[var(--ui-text-muted)]">
                No global corporate splits published yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                      <th className="border-b border-[var(--ui-border)] p-2.5">Effective Date</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Instrument</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Type</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Split Ratio</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {corporateActions.map((ca) => (
                      <tr key={ca.id}>
                        <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                          {ca.effectiveDate}
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <strong>{ca.ticker}</strong> (<code>{ca.mic}</code>)
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <code>{ca.actionType}</code>
                        </td>
                        <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                          {ca.splitRatio}
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          {ca.notes ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        </section>
      ) : null}

      {/* TAB 3: MARKET DATA HEALTH */}
      {activeTab === "health" ? (
        <section
          id="panel-health"
          role="tabpanel"
          aria-labelledby="tab-health"
          className="space-y-5"
        >
          <article className="ui-card">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 text-lg font-semibold">
                Stale, Missing, or Errored Tickers (Threshold:{" "}
                {dataHealth.staleThresholdMinutes}m)
              </h3>
              <button
                type="button"
                className="ui-btn ui-btn-primary"
                disabled={isSyncing}
                onClick={() => void handleManualSync()}
              >
                {isSyncing ? "Running Sync..." : "Run Market & NBP Sync Now"}
              </button>
            </div>
            {dataHealth.staleTickers.length === 0 ? (
              <p className="m-0 text-sm text-[var(--ui-success)] font-semibold">
                All active non-cash instruments have fresh cached market quotes.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                      <th className="border-b border-[var(--ui-border)] p-2.5">Ticker / MIC</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Provider</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Status</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Last Fetched</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Last Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dataHealth.staleTickers.map((t) => (
                      <tr key={t.instrumentId}>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <strong>{t.ticker}</strong> (<code>{t.mic}</code>)
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          {t.provider ?? "—"}
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <span className={getStatusBadgeClass(t.status)}>
                            {t.status}
                          </span>
                        </td>
                        <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                          {formatUtcTimestamp(t.fetchedAt)}
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5 text-xs text-[var(--ui-danger)]">
                          {t.lastError ?? "No cached price recorded"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>

          <article className="ui-card">
            <h3 className="mt-0 mb-3 text-lg font-semibold">
              Recent Background Sync Worker Runs
            </h3>
            {dataHealth.recentSyncLogs.length === 0 ? (
              <p className="m-0 text-sm text-[var(--ui-text-muted)]">
                No sync runs logged yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                      <th className="border-b border-[var(--ui-border)] p-2.5">Started (UTC)</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Provider</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Status</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Succeeded / Attempted</th>
                      <th className="border-b border-[var(--ui-border)] p-2.5">Error Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dataHealth.recentSyncLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                          {formatUtcTimestamp(log.startedAt)}
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <code>{log.provider}</code>
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5">
                          <span className={getStatusBadgeClass(log.status)}>
                            {log.status}
                          </span>
                        </td>
                        <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                          {log.tickersSucceeded} / {log.tickersAttempted} (failed:{" "}
                          {log.tickersFailed})
                        </td>
                        <td className="border-b border-[var(--ui-border)] p-2.5 text-xs">
                          {log.errorSummary ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        </section>
      ) : null}

      {/* TAB 4: USERS & INVITES */}
      {activeTab === "users" ? (
        <section
          id="panel-users"
          role="tabpanel"
          aria-labelledby="tab-users"
          className="space-y-5"
        >
          <article className="ui-card">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 className="m-0 text-lg font-semibold">
                  Single-Use Invite Codes (AC-2, AC-26)
                </h3>
                <p className="mt-1 mb-0 text-xs text-[var(--ui-text-muted)]">
                  Invite codes are stored hashed (SHA-256) and consumed
                  atomically during registration.
                </p>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label
                    htmlFor="invite-ttl-days"
                    className="mb-1 block text-xs font-semibold"
                  >
                    Expires (Days)
                  </label>
                  <input
                    id="invite-ttl-days"
                    type="number"
                    min={1}
                    max={90}
                    className="ui-tabular min-h-11 w-24 rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                    value={inviteExpiresDays}
                    onChange={(e) => setInviteExpiresDays(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  disabled={isMutating}
                  onClick={() => void handleGenerateInvite()}
                >
                  Generate Single-Use Invite
                </button>
              </div>
            </div>

            {latestCreatedInvite ? (
              <div
                className="mb-4 rounded-[var(--ui-radius-sm)] border border-[var(--ui-primary)] bg-[var(--ui-primary-tint)] p-3 text-sm"
                role="status"
              >
                One-time plaintext code:{" "}
                <code className="font-bold">{latestCreatedInvite.inviteCode}</code>
              </div>
            ) : null}

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                    <th className="border-b border-[var(--ui-border)] p-2.5">Prefix</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">State</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Expires (UTC)</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Created (UTC)</th>
                  </tr>
                </thead>
                <tbody>
                  {invites.map((inv) => (
                    <tr key={inv.id}>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <code>{inv.codePrefix}…</code>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <span
                          className={getStatusBadgeClass(
                            inv.usedAt ? "PENDING_APPROVAL" : "ACTIVE",
                          )}
                        >
                          {inv.usedAt ? "REDEEMED" : "AVAILABLE"}
                        </span>
                      </td>
                      <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                        {formatUtcTimestamp(inv.expiresAt)}
                      </td>
                      <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                        {formatUtcTimestamp(inv.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </article>

          <article className="ui-card">
            <h3 className="mt-0 mb-3 text-lg font-semibold">
              User Access Governance (Zero Portfolio Exposure)
            </h3>
            <div className="overflow-x-auto">
              <table
                className="w-full border-collapse text-left text-sm"
                aria-label="Full user access management table"
              >
                <thead>
                  <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                    <th className="border-b border-[var(--ui-border)] p-2.5">User</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Role</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Status</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Plan Tier</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">2FA</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id}>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <div>
                          <strong>{user.name}</strong>
                        </div>
                        <code className="text-xs">{user.email}</code>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <code>{user.role}</code>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <span className={getStatusBadgeClass(user.status)}>
                          {user.status}
                        </span>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <code>{user.planTier}</code>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        {user.twoFactorEnabled ? "Enabled" : "Off"}
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="ui-btn"
                            disabled={isMutating}
                            onClick={() =>
                              void handleUpdateUser(
                                user.id,
                                {
                                  planTier:
                                    user.planTier === "FREE" ? "PRO" : "FREE",
                                },
                                `Updated plan tier for ${user.email}.`,
                              )
                            }
                          >
                            Switch to {user.planTier === "FREE" ? "PRO" : "FREE"}
                          </button>
                          {user.status !== "ACTIVE" ? (
                            <button
                              type="button"
                              className="ui-btn"
                              disabled={isMutating}
                              onClick={() =>
                                void handleUpdateUser(
                                  user.id,
                                  { status: "ACTIVE" },
                                  `Activated ${user.email}.`,
                                )
                              }
                            >
                              Activate
                            </button>
                          ) : user.role !== "ADMIN" ? (
                            <button
                              type="button"
                              className="ui-btn"
                              disabled={isMutating}
                              onClick={() =>
                                void handleUpdateUser(
                                  user.id,
                                  { status: "SUSPENDED" },
                                  `Suspended ${user.email}.`,
                                )
                              }
                            >
                              Suspend
                            </button>
                          ) : null}
                          {user.twoFactorEnabled ? (
                            <button
                              type="button"
                              className="ui-btn"
                              disabled={isMutating}
                              onClick={() =>
                                void handleUpdateUser(
                                  user.id,
                                  { resetTwoFactor: true },
                                  `Reset TOTP 2FA for ${user.email}.`,
                                )
                              }
                            >
                              Reset 2FA
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </article>
        </section>
      ) : null}

      {/* TAB 5: IMPERSONATION & AUDIT LOGS */}
      {activeTab === "audit" ? (
        <section
          id="panel-audit"
          role="tabpanel"
          aria-labelledby="tab-audit"
          className="space-y-5"
        >
          <article className="ui-card">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 text-lg font-semibold">
                Consent-Based Support Impersonation (AC-27)
              </h3>
              <span
                className={getStatusBadgeClass(
                  impersonation.active ? "ACTIVE" : "PENDING_APPROVAL",
                )}
              >
                {impersonation.active
                  ? `Active: ${impersonation.targetEmail}`
                  : "No Active Session"}
              </span>
            </div>
            <form
              onSubmit={(e) => void handleStartImpersonation(e)}
              className="flex flex-wrap items-end gap-3"
              noValidate
            >
              <div className="min-w-[16rem] flex-1">
                <label
                  htmlFor="audit-tab-consent-token"
                  className="mb-1 block text-sm font-semibold"
                >
                  Support Consent Token
                </label>
                <input
                  id="audit-tab-consent-token"
                  type="text"
                  className="min-h-11 w-full rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base"
                  value={consentTokenInput}
                  onChange={(e) => {
                    setConsentTokenInput(e.target.value);
                    setConsentTokenError(null);
                  }}
                  placeholder="cst_..."
                />
              </div>
              <button
                type="submit"
                className="ui-btn ui-btn-primary"
                disabled={isMutating}
              >
                Start Support View
              </button>
              {impersonation.active ? (
                <button
                  type="button"
                  className="ui-btn"
                  disabled={isMutating}
                  onClick={() => void handleStopImpersonation()}
                >
                  End Support View
                </button>
              ) : null}
            </form>
          </article>

          <article className="ui-card">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h3 className="m-0 text-lg font-semibold">
                Paginated Immutable Audit Log ({auditLogs.total} total)
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="audit-action-filter" className="sr-only">
                  Filter by audit action
                </label>
                <input
                  id="audit-action-filter"
                  type="text"
                  className="min-h-11 rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-sm"
                  value={auditActionFilter}
                  onChange={(e) => setAuditActionFilter(e.target.value)}
                  placeholder="Filter action (e.g. IMPERSONATION_STARTED)"
                />
                <button
                  type="button"
                  className="ui-btn"
                  onClick={() => void refreshAuditLogs(1, auditActionFilter)}
                >
                  Apply Filter
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                    <th className="border-b border-[var(--ui-border)] p-2.5">Timestamp (UTC)</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Admin</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Action</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Resource</th>
                    <th className="border-b border-[var(--ui-border)] p-2.5">Target / Consent</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.items.map((entry) => (
                    <tr key={entry.id}>
                      <td className="ui-tabular border-b border-[var(--ui-border)] p-2.5">
                        {formatUtcTimestamp(entry.createdAt)}
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <code>{entry.adminEmail ?? entry.adminId}</code>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <span className={getAuditBadgeClass(entry.action)}>
                          {entry.action}
                        </span>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5">
                        <code>
                          {entry.resourceType}: {entry.resourceId}
                        </code>
                      </td>
                      <td className="border-b border-[var(--ui-border)] p-2.5 text-xs">
                        {entry.targetEmail ?? entry.targetUserId ?? "—"}
                        {entry.consentId ? ` (consent ${entry.consentId})` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[var(--ui-text-muted)]">
                Page {auditLogs.page} of {auditLogs.totalPages}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="ui-btn"
                  disabled={auditLogs.page <= 1}
                  onClick={() => void refreshAuditLogs(auditLogs.page - 1)}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="ui-btn"
                  disabled={auditLogs.page >= auditLogs.totalPages}
                  onClick={() => void refreshAuditLogs(auditLogs.page + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          </article>
        </section>
      ) : null}

      <AdminConsoleModal
        modal={modal}
        instruments={instruments}
        isSubmitting={isMutating}
        errorMessage={modalError}
        onClose={closeModal}
        onSwitchMode={(mode) => setModal({ mode })}
        onSubmitSplit={handleSubmitSplit}
        onSubmitCreateInstrument={handleSubmitCreateInstrument}
        onSubmitEditInstrument={handleSubmitEditInstrument}
      />
    </AppShell>
  );
}
