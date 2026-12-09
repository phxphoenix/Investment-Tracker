import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { PortfolioDashboardView } from "@/features/portfolio-dashboard/components/PortfolioDashboardView";
import { getPortfolioDashboardData } from "@/features/portfolio-dashboard/server/dashboard-service";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  let principal;
  try {
    principal = await requirePortfolioPrincipal();
  } catch (error) {
    if (error instanceof AppError && error.code === "UNAUTHORIZED") {
      redirect("/login?callbackUrl=%2Fdashboard");
    }
    if (
      error instanceof AppError &&
      (error.code === "ADMIN_CONSENT_REQUIRED" || error.code === "FORBIDDEN")
    ) {
      return (
        <AppShell
          title="Portfolio Overview & P&L Decomposition"
          showPrivacyToggle={true}
        >
          <section
            className="ui-card border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] text-[var(--ui-danger)]"
            role="alert"
          >
            <h2 className="mt-0 mb-2 text-lg font-bold">
              403 {error.code} — Access Restricted
            </h2>
            <p className="mt-0 mb-4 text-sm">
              {error.detail} Start a user-authorized consent session in the Admin
              Console to view a user&apos;s portfolio.
            </p>
            <Link href="/admin" className="ui-btn ui-btn-primary">
              Go to Admin Console
            </Link>
          </section>
        </AppShell>
      );
    }
    throw error;
  }

  const initialData = await getPortfolioDashboardData(principal);
  return <PortfolioDashboardView initialData={initialData} />;
}
