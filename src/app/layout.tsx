import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { PrivacyProvider } from "@/components/PrivacyProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vestra Ledger — Multi-Currency Investment Tracker",
  description:
    "Immutable-history multi-currency portfolio ledger with fixed-point WAC accounting, Price vs. FX decomposition, and Privacy-by-Design controls.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        <PrivacyProvider>{children}</PrivacyProvider>
      </body>
    </html>
  );
}
