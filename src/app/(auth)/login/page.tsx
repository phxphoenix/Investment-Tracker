import { Suspense } from "react";
import { AuthAccessView } from "@/features/auth-access/components/AuthAccessView";
import { getFeatureFlags } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  const flags = getFeatureFlags();

  return (
    <Suspense fallback={<div className="p-8 text-center text-sm">Loading sign-in...</div>}>
      <AuthAccessView
        initialMode="signin"
        inviteOnlyMode={flags.inviteOnlyMode}
        googleOAuthEnabled={flags.googleOAuth}
      />
    </Suspense>
  );
}
