import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { AdminConsoleView } from "@/features/admin-console/components/AdminConsoleView";
import { getAdminConsoleBootstrap } from "@/features/admin-console/server/admin-service";
import { requireAdmin } from "@/lib/auth-guards";
import { AppError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  let admin;
  try {
    admin = await requireAdmin();
  } catch (error) {
    if (error instanceof AppError && error.code === "UNAUTHORIZED") {
      redirect("/login?callbackUrl=%2Fadmin");
    }
    if (error instanceof AppError && error.code === "FORBIDDEN") {
      return (
        <AppShell
          title="Admin Console: Market Health, Splits, Access & Audit Logs"
          eyebrow="Vestra Ledger · Privacy-by-Design Governance"
          showPrivacyToggle={false}
        >
          <section
            className="ui-card border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] text-[var(--ui-danger)]"
            role="alert"
          >
            <h2 className="mt-0 mb-2 text-lg font-bold">
              403 FORBIDDEN — Administrator Privileges Required
            </h2>
            <p className="mt-0 mb-4 text-sm">
              Standard portfolio accounts cannot access the Privacy-by-Design
              Admin Console.
            </p>
            <Link href="/dashboard" className="ui-btn ui-btn-primary">
              Return to Portfolio Dashboard
            </Link>
          </section>
        </AppShell>
      );
    }
    throw error;
  }

  const hdrs = await headers();
  const bootstrap = await getAdminConsoleBootstrap(admin, hdrs.get("cookie"));
  return <AdminConsoleView initialData={bootstrap} />;
}
