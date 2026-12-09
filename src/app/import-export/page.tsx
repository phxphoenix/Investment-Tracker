import { redirect } from "next/navigation";
import type { ImpersonationBannerInfo } from "@/components/AppShell";
import { CsvImportExportView } from "@/features/csv-import-export/components/CsvImportExportView";
import { getSessionPrincipal, requirePortfolioPrincipal } from "@/lib/auth-guards";
import { AppError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export default async function ImportExportPage() {
  const user = await getSessionPrincipal();
  if (!user) {
    redirect("/login?callbackUrl=%2Fimport-export");
  }
  if (user.status !== "ACTIVE") {
    redirect("/login?error=suspended");
  }

  let impersonation: ImpersonationBannerInfo | null = null;
  let adminConsentRequired = false;

  try {
    const principal = await requirePortfolioPrincipal();
    if (principal.isImpersonated && principal.targetEmail && principal.consentId) {
      impersonation = {
        targetEmail: principal.targetEmail,
        consentId: principal.consentId,
        expiresAtLabel: principal.impersonationExpiresAt
          ? principal.impersonationExpiresAt.toISOString()
          : "active",
      };
    }
  } catch (error) {
    if (error instanceof AppError && error.code === "ADMIN_CONSENT_REQUIRED") {
      adminConsentRequired = true;
    } else {
      throw error;
    }
  }

  return (
    <CsvImportExportView
      impersonation={impersonation}
      adminConsentRequired={adminConsentRequired}
    />
  );
}
