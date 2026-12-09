import { redirect } from "next/navigation";
import { getSessionPrincipal } from "@/lib/auth-guards";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const sessionUser = await getSessionPrincipal();
  if (!sessionUser) {
    redirect("/login?callbackUrl=%2Fdashboard");
  }
  redirect("/dashboard");
}
