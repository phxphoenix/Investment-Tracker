import Link from "next/link";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { listInstrumentsForUser } from "@/features/instrument-taxonomy/server/taxonomy-service";
import { InstrumentTaxonomyView } from "@/features/instrument-taxonomy/components/InstrumentTaxonomyView";
import { requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export default async function InstrumentsPage() {
  let principal;
  try {
    principal = await requirePortfolioPrincipal();
  } catch (error) {
    if (error instanceof AppError && error.code === "UNAUTHORIZED") {
      redirect("/login?callbackUrl=%2Finstruments");
    }
    if (
      error instanceof AppError &&
      (error.code === "ADMIN_CONSENT_REQUIRED" || error.code === "FORBIDDEN")
    ) {
      return (
        <AppShell
          title="Instrument Dictionary, User Overrides & Custom Tags"
          showPrivacyToggle={false}
        >
          <section
            className="ui-card border-[var(--ui-danger)] bg-[var(--ui-danger-bg)] text-[var(--ui-danger)]"
            role="alert"
          >
            <h2 className="mt-0 mb-2 text-lg font-bold">
              403 {error.code} — Access Restricted
            </h2>
            <p className="mt-0 mb-4 text-sm">
              {error.detail} Manage global instruments or start a consented
              support session from the Admin Console.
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

  const instruments = await listInstrumentsForUser(principal.tenantUserId);
  const impersonation =
    principal.isImpersonated &&
    principal.targetEmail &&
    principal.consentId &&
    principal.impersonationExpiresAt
      ? {
          targetEmail: principal.targetEmail,
          consentId: principal.consentId,
          expiresAt: principal.impersonationExpiresAt.toISOString(),
        }
      : null;

  return (
    <InstrumentTaxonomyView
      initialInstruments={instruments}
      impersonation={impersonation}
    />
  );
}
