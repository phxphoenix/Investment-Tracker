"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AppShell, type ImpersonationBannerInfo } from "@/components/AppShell";
import { MonetaryValue } from "@/components/PrivacyProvider";
import type { BrokerAccountDto } from "@/contracts/accounts";
import type { AssetClass } from "@/contracts/instruments";
import type { TransactionDto, TransactionType } from "@/contracts/transactions";
import { AccountModal } from "./AccountModal";
import { TransactionModal } from "./TransactionModal";
import {
  formatExecutedAtDisplay,
  formatFxDisplay,
  formatMoneyDisplay,
} from "./formatters";

export interface LedgerInstrumentOption {
  id: string;
  ticker: string;
  mic: string;
  isin: string | null;
  name: string;
  currency: string;
  assetClass: AssetClass;
}

export interface TransactionLedgerViewProps {
  initialAccounts: BrokerAccountDto[];
  initialTransactions: TransactionDto[];
  initialNextCursor: string | null;
  instruments: LedgerInstrumentOption[];
  initialHeldQuantities: Record<string, string>;
  impersonation?: ImpersonationBannerInfo | null;
}

function getTypeBadgeClass(type: TransactionType): string {
  switch (type) {
    case "BUY":
      return "inline-block rounded-full bg-[var(--ui-success-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-success)]";
    case "SELL":
    case "WHT":
    case "FEE":
      return "inline-block rounded-full bg-[var(--ui-danger-bg)] px-2 py-0.5 text-xs font-bold text-[var(--ui-danger)]";
    case "DIVIDEND":
      return "inline-block rounded-full bg-[var(--ui-primary-tint)] px-2 py-0.5 text-xs font-bold text-[var(--ui-primary)]";
    case "SPLIT":
      return "inline-block rounded-full bg-[#ede9fe] px-2 py-0.5 text-xs font-bold text-[#5b21b6]";
  }
}

export function TransactionLedgerView({
  initialAccounts,
  initialTransactions,
  initialNextCursor,
  instruments,
  initialHeldQuantities,
  impersonation,
}: TransactionLedgerViewProps) {
  const router = useRouter();
  const [accounts, setAccounts] = useState<BrokerAccountDto[]>(initialAccounts);
  const [transactions, setTransactions] =
    useState<TransactionDto[]>(initialTransactions);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [heldQuantities] = useState<Record<string, string>>(
    initialHeldQuantities,
  );

  const [activeAccountId, setActiveAccountId] = useState<string>("ALL");
  const [typeFilter, setTypeFilter] = useState<string>("ALL");
  const [loadingMore, setLoadingMore] = useState(false);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const [txModalOpen, setTxModalOpen] = useState(false);
  const [editingTransaction, setEditingTransaction] =
    useState<TransactionDto | null>(null);

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<BrokerAccountDto | null>(
    null,
  );

  const filteredTransactions = useMemo(() => {
    return transactions.filter((tx) => {
      const acctMatch =
        activeAccountId === "ALL" || tx.accountId === activeAccountId;
      const typeMatch = typeFilter === "ALL" || tx.type === typeFilter;
      return acctMatch && typeMatch;
    });
  }, [transactions, activeAccountId, typeFilter]);

  const activeAccountObj =
    activeAccountId === "ALL"
      ? null
      : (accounts.find((a) => a.id === activeAccountId) ?? null);

  const handleOpenNewTx = () => {
    setErrorBanner(null);
    setEditingTransaction(null);
    setTxModalOpen(true);
  };

  const handleOpenEditTx = (tx: TransactionDto) => {
    setErrorBanner(null);
    setEditingTransaction(tx);
    setTxModalOpen(true);
  };

  const handleDeleteTx = async (tx: TransactionDto) => {
    setErrorBanner(null);
    setStatusBanner(null);
    try {
      const res = await fetch(`/api/transactions/${tx.id}`, {
        method: "DELETE",
      });
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; code?: string; detail?: string }
        | null;

      if (!res.ok) {
        const prefix = payload?.code ? `${payload.code}: ` : "";
        setErrorBanner(
          `${prefix}${payload?.detail ?? "Unable to delete transaction."}`,
        );
        return;
      }

      setTransactions((prev) => prev.filter((item) => item.id !== tx.id));
      setStatusBanner(`Deleted ${tx.type} transaction for ${tx.ticker}.`);
      router.refresh();
    } catch {
      setErrorBanner("Network error while deleting transaction.");
    }
  };

  const handleDeleteSelectedAccount = async (account: BrokerAccountDto) => {
    setErrorBanner(null);
    setStatusBanner(null);
    try {
      const res = await fetch(`/api/accounts/${account.id}`, {
        method: "DELETE",
      });
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; code?: string; detail?: string }
        | null;

      if (!res.ok) {
        const prefix = payload?.code ? `${payload.code}: ` : "";
        setErrorBanner(
          `${prefix}${payload?.detail ?? "Unable to delete logical account."}`,
        );
        return;
      }

      setAccounts((prev) => prev.filter((item) => item.id !== account.id));
      setActiveAccountId("ALL");
      setStatusBanner(`Deleted logical account "${account.name}".`);
      router.refresh();
    } catch {
      setErrorBanner("Network error while deleting logical account.");
    }
  };

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setErrorBanner(null);
    try {
      const params = new URLSearchParams({ cursor: nextCursor, limit: "50" });
      const res = await fetch(`/api/transactions?${params.toString()}`);
      if (!res.ok) {
        setErrorBanner("Failed to load older ledger entries.");
        return;
      }
      const data = (await res.json()) as {
        items: TransactionDto[];
        nextCursor: string | null;
      };
      setTransactions((prev) => {
        const seen = new Set(prev.map((t) => t.id));
        return [...prev, ...data.items.filter((t) => !seen.has(t.id))];
      });
      setNextCursor(data.nextCursor);
    } catch {
      setErrorBanner("Network error while loading ledger entries.");
    } finally {
      setLoadingMore(false);
    }
  };

  const handleEndImpersonation = async () => {
    await fetch("/api/admin/impersonation/stop", { method: "POST" }).catch(
      () => {},
    );
    router.push("/admin");
    router.refresh();
  };

  return (
    <AppShell
      title="Transaction Ledger & Logical Accounts"
      eyebrow="Vestra Ledger · Immutable History & Fixed-Point WAC Engine"
      showPrivacyToggle={true}
      impersonation={
        impersonation
          ? {
              ...impersonation,
              onEndImpersonation: handleEndImpersonation,
            }
          : null
      }
      headerActions={
        <>
          <button
            type="button"
            id="new-account-btn"
            className="ui-btn"
            aria-haspopup="dialog"
            aria-controls="account-modal"
            onClick={() => {
              setEditingAccount(null);
              setAccountModalOpen(true);
            }}
          >
            + Logical Account
          </button>
          <button
            type="button"
            id="new-tx-btn"
            className="ui-btn ui-btn-primary"
            aria-haspopup="dialog"
            aria-controls="tx-modal"
            onClick={handleOpenNewTx}
          >
            + New Transaction
          </button>
        </>
      }
    >
      {errorBanner ? (
        <section
          role="alert"
          className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] px-5 py-4 text-[var(--ui-danger)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-base font-bold">
                Ledger Guardrail Alert
              </h2>
              <p className="mt-1 mb-0 text-sm">{errorBanner}</p>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="ui-btn"
            >
              Dismiss
            </button>
          </div>
        </section>
      ) : null}

      {statusBanner ? (
        <div
          role="status"
          aria-live="polite"
          className="mb-5 rounded-[var(--ui-radius-md)] border border-[var(--ui-success)] bg-[var(--ui-success-bg)] px-4 py-3 text-sm font-medium text-[var(--ui-success)]"
        >
          {statusBanner}
        </div>
      ) : null}

      {/* Logical Account Switcher (AC-5) */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label="Filter ledger by logical account"
        >
          <button
            type="button"
            aria-pressed={activeAccountId === "ALL"}
            onClick={() => setActiveAccountId("ALL")}
            className={
              activeAccountId === "ALL"
                ? "min-h-[2.75rem] cursor-pointer rounded-full border border-[var(--ui-primary)] bg-[var(--ui-primary)] px-3.5 py-1.5 text-[0.9375rem] font-semibold text-white"
                : "min-h-[2.75rem] cursor-pointer rounded-full border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3.5 py-1.5 text-[0.9375rem] font-semibold text-[var(--ui-text)]"
            }
          >
            All Accounts
          </button>
          {accounts.map((acct) => {
            const pressed = activeAccountId === acct.id;
            return (
              <button
                key={acct.id}
                type="button"
                aria-pressed={pressed}
                onClick={() => setActiveAccountId(acct.id)}
                className={
                  pressed
                    ? "min-h-[2.75rem] cursor-pointer rounded-full border border-[var(--ui-primary)] bg-[var(--ui-primary)] px-3.5 py-1.5 text-[0.9375rem] font-semibold text-white"
                    : "min-h-[2.75rem] cursor-pointer rounded-full border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3.5 py-1.5 text-[0.9375rem] font-semibold text-[var(--ui-text)]"
                }
              >
                {acct.name}
              </button>
            );
          })}
        </div>

        {activeAccountObj ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setEditingAccount(activeAccountObj);
                setAccountModalOpen(true);
              }}
              className="ui-btn text-sm"
            >
              Rename Account
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteSelectedAccount(activeAccountObj)}
              className="ui-btn border-[var(--ui-danger)] text-sm text-[var(--ui-danger)]"
            >
              Delete Account
            </button>
          </div>
        ) : null}
      </div>

      {transactions.length === 0 ? (
        <section
          aria-labelledby="empty-heading"
          className="ui-card py-12 text-center"
        >
          <h2 id="empty-heading" className="mt-0 mb-2 text-xl font-bold">
            No Transactions Recorded in This Ledger
          </h2>
          <p className="mx-auto mt-0 mb-6 max-w-[30rem] text-[var(--ui-text-muted)]">
            Create a logical broker account (<code>XTB</code>,{" "}
            <code>mBank</code>, <code>IKE</code>, <code>Crypto</code>) and add
            your first <code>BUY</code>, <code>DIVIDEND</code>, or{" "}
            <code>SPLIT</code> entry.
          </p>
          <button
            type="button"
            onClick={handleOpenNewTx}
            className="ui-btn ui-btn-primary"
            aria-haspopup="dialog"
            aria-controls="tx-modal"
          >
            Record First Transaction
          </button>
        </section>
      ) : (
        <article className="ui-card">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="m-0 text-lg font-semibold text-[var(--ui-text)]">
                Immutable Transaction History (6 MVP Operation Types)
              </h2>
              <p className="mt-1 mb-0 text-[0.8125rem] text-[var(--ui-text-muted)]">
                Showing {filteredTransactions.length} transaction(s) in{" "}
                {activeAccountObj ? activeAccountObj.name : "All Accounts"} &middot;
                Chronological fixed-point WAC replay
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="type-filter-select" className="sr-only">
                Filter by operation type
              </label>
              <select
                id="type-filter-select"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="min-h-[2.75rem] rounded-[var(--ui-radius-sm)] border border-[var(--ui-border)] bg-[var(--ui-surface)] px-3 py-2 text-base text-[var(--ui-text)]"
              >
                <option value="ALL">
                  All Types (BUY/SELL/DIVIDEND/WHT/FEE/SPLIT)
                </option>
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
                <option value="DIVIDEND">DIVIDEND</option>
                <option value="WHT">WHT</option>
                <option value="FEE">FEE</option>
                <option value="SPLIT">SPLIT</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="bg-[var(--ui-surface-muted)] text-[var(--ui-text-muted)]">
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-sm font-semibold whitespace-nowrap"
                  >
                    Executed At
                  </th>
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-sm font-semibold whitespace-nowrap"
                  >
                    Account
                  </th>
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-sm font-semibold whitespace-nowrap"
                  >
                    Type
                  </th>
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-sm font-semibold whitespace-nowrap"
                  >
                    Instrument
                  </th>
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-right text-sm font-semibold whitespace-nowrap"
                  >
                    Quantity / Ratio
                  </th>
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-right text-sm font-semibold whitespace-nowrap"
                  >
                    Unit Price
                  </th>
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-right text-sm font-semibold whitespace-nowrap"
                  >
                    FX to PLN
                  </th>
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-right text-sm font-semibold whitespace-nowrap"
                  >
                    Fee
                  </th>
                  <th
                    scope="col"
                    className="border-b border-[var(--ui-border)] p-3 text-right text-sm font-semibold whitespace-nowrap"
                  >
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredTransactions.map((tx) => (
                  <tr key={tx.id}>
                    <td className="ui-tabular border-b border-[var(--ui-border)] p-3 align-top text-sm whitespace-nowrap">
                      {formatExecutedAtDisplay(tx.executedAt)}
                    </td>
                    <td className="border-b border-[var(--ui-border)] p-3 align-top text-sm">
                      {tx.accountName}
                    </td>
                    <td className="border-b border-[var(--ui-border)] p-3 align-top text-sm">
                      <span className={getTypeBadgeClass(tx.type)}>
                        {tx.type}
                      </span>
                    </td>
                    <td className="border-b border-[var(--ui-border)] p-3 align-top text-sm">
                      <strong>{tx.ticker}</strong>
                      <span className="block text-[0.8125rem] text-[var(--ui-text-muted)]">
                        {tx.isin ? `${tx.isin} · ` : ""}
                        {tx.mic} &middot; {tx.currency}
                      </span>
                    </td>
                    <td className="ui-tabular border-b border-[var(--ui-border)] p-3 text-right align-top text-sm whitespace-nowrap">
                      {tx.type === "SPLIT" && tx.splitRatio
                        ? `Ratio ${tx.splitRatio}`
                        : tx.quantity}
                    </td>
                    <td className="border-b border-[var(--ui-border)] p-3 text-right align-top text-sm whitespace-nowrap">
                      <MonetaryValue
                        value={formatMoneyDisplay(tx.unitPrice, tx.currency)}
                        currency={tx.currency}
                      />
                    </td>
                    <td className="ui-tabular border-b border-[var(--ui-border)] p-3 text-right align-top text-sm whitespace-nowrap">
                      {formatFxDisplay(tx.fxRateToPln)}
                      <span className="mt-0.5 block">
                        <span
                          className={
                            tx.fxSource === "NBP_CARRY_FORWARD"
                              ? "inline-block rounded-full bg-[var(--ui-warning-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--ui-warning)]"
                              : "inline-block rounded-full bg-[var(--ui-surface-muted)] px-2 py-0.5 text-xs font-semibold text-[var(--ui-text-muted)]"
                          }
                        >
                          {tx.fxSource}
                        </span>
                      </span>
                    </td>
                    <td className="border-b border-[var(--ui-border)] p-3 text-right align-top text-sm whitespace-nowrap">
                      <MonetaryValue
                        value={formatMoneyDisplay(tx.fee, tx.currency)}
                        currency={tx.currency}
                      />
                    </td>
                    <td className="border-b border-[var(--ui-border)] p-3 text-right align-top text-sm whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleOpenEditTx(tx)}
                          className="ui-btn text-xs"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTx(tx)}
                          className="ui-btn border-[var(--ui-danger)] text-xs text-[var(--ui-danger)]"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {nextCursor ? (
            <div className="mt-4 flex justify-center">
              <button
                type="button"
                onClick={() => void handleLoadMore()}
                disabled={loadingMore}
                className="ui-btn"
              >
                {loadingMore ? "Loading..." : "Load Older Transactions"}
              </button>
            </div>
          ) : null}
        </article>
      )}

      {txModalOpen ? (
        <TransactionModal
          key={editingTransaction?.id ?? "new-tx"}
          editingTransaction={editingTransaction}
          accounts={accounts}
          instruments={instruments}
          heldQuantities={heldQuantities}
          defaultAccountId={activeAccountId === "ALL" ? null : activeAccountId}
          onClose={() => setTxModalOpen(false)}
          onErrorBanner={(msg) => setErrorBanner(msg)}
          onSaved={(savedTx, isEdit) => {
            setTxModalOpen(false);
            setErrorBanner(null);
            setTransactions((prev) => {
              if (isEdit) {
                return prev.map((t) => (t.id === savedTx.id ? savedTx : t));
              }
              return [savedTx, ...prev];
            });
            setStatusBanner(
              isEdit
                ? `Updated ${savedTx.type} transaction for ${savedTx.ticker}.`
                : `Recorded ${savedTx.type} transaction for ${savedTx.ticker}.`,
            );
            router.refresh();
          }}
        />
      ) : null}

      {accountModalOpen ? (
        <AccountModal
          key={editingAccount?.id ?? "new-acct"}
          editingAccount={editingAccount}
          onClose={() => setAccountModalOpen(false)}
          onSaved={(savedAcct, isEdit) => {
            setAccountModalOpen(false);
            setErrorBanner(null);
            setAccounts((prev) => {
              if (isEdit) {
                return prev.map((a) => (a.id === savedAcct.id ? savedAcct : a));
              }
              return [...prev, savedAcct];
            });
            setActiveAccountId(savedAcct.id);
            setStatusBanner(
              isEdit
                ? `Updated logical account "${savedAcct.name}".`
                : `Created logical account "${savedAcct.name}".`,
            );
            router.refresh();
          }}
        />
      ) : null}
    </AppShell>
  );
}
