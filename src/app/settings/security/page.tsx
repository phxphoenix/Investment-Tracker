import { redirect } from "next/navigation";
import { SecuritySettingsView } from "@/features/auth-access/components/SecuritySettingsView";
import { listSupportConsents } from "@/features/auth-access/server/consent-service";
import { getSessionPrincipal } from "@/lib/auth-guards";

export const dynamic = "force-dynamic";

export default async function SecuritySettingsPage() {
  const user = await getSessionPrincipal();
  if (!user) {
    redirect("/login?callbackUrl=%2Fsettings%2Fsecurity");
  }
  if (user.status !== "ACTIVE") {
    redirect("/login?error=suspended");
  }

  const initialConsents =
    user.role === "USER" ? await listSupportConsents(user.id) : [];

  return <SecuritySettingsView user={user} initialConsents={initialConsents} />;
}
