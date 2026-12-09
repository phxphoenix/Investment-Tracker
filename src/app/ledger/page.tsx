import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { TransactionLedgerView } from "@/features/transaction-ledger/components/TransactionLedgerView";
import { listLedgerPageData } from "@/features/transaction-ledger/server/transactions-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export default async function LedgerPage() {
  let principal;
  try {
    principal = await requirePortfolioPrincipal();
  } catch (error) {
    if (error instanceof AppError && error.code === "UNAUTHORIZED") {
      redirect("/login?callbackUrl=%2Fledger");
    }
    if (error instanceof AppError && error.code === "ADMIN_CONSENT_REQUIRED") {
      return (
        <AppShell
          title="Transaction Ledger & Logical Accounts"
          eyebrow="Vestra Ledger · Privacy-by-Design Access Guard"
          showPrivacyToggle={false}
        >
          <section
            role="alert"
            className="rounded-[var(--ui-radius-md)] border border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] p-5 text-[var(--ui-danger)]"
          >
            <h2 className="mt-0 mb-2 text-lg font-bold">
              403 ADMIN_CONSENT_REQUIRED &mdash; Zero Default Portfolio Access
            </h2>
            <p className="mt-0 mb-4 text-sm">
              Administrators cannot view or modify investor transaction ledgers
              without an active, user-issued support consent token.
            </p>
            <Link href="/admin" className="ui-btn ui-btn-primary">
              Return to Admin Console
            </Link>
          </section>
        </AppShell>
      );
    }
    throw error;
  }

  const pageData = await listLedgerPageData(principal.tenantUserId);

  return (
    <TransactionLedgerView
      initialAccounts={pageData.accounts}
      initialTransactions={pageData.transactions}
      initialNextCursor={pageData.nextCursor}
      instruments={pageData.instruments}
      initialHeldQuantities={pageData.heldQuantities}
      impersonation={
        principal.isImpersonated && principal.targetEmail && principal.consentId
          ? {
              targetEmail: principal.targetEmail,
              consentId: principal.consentId,
              expiresAtLabel: principal.impersonationExpiresAt
                ? principal.impersonationExpiresAt.toISOString()
                : "active",
            }
          : null
      }
    />
  );
}
